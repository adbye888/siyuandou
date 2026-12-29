import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  formatDateKey,
  type DailyCandidateStatus,
  type DailyDigestConfig,
  type DailyDigestReport,
  type DailyDigestWebhookType,
  type MissingProductGapItem,
  type StoreProfile,
} from '@douyin-assistant/shared';
import {
  AlertTriangle,
  BellRing,
  CalendarCheck2,
  CheckCircle2,
  Clock,
  Flame,
  PackagePlus,
  RefreshCw,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react';
import { cloudAdminApi } from '../api';
import {
  DEFAULT_PRODUCT_FIELD_QUICK_TAGS,
  normalizeClientQuickTags,
  PRODUCT_QUICK_TAG_FIELD_MAP,
  type ProductFieldQuickTagsMap,
  type ProductQuickTagFieldKey,
} from '../productQuickTags';
import { QuickTagFieldInput } from './QuickTagFieldInput';
import { QuickTagManagerModal } from './QuickTagManagerModal';

interface DailyDigestViewProps {
  stores: StoreProfile[];
  onNotify: (msg: string, err?: boolean) => void;
  onPendingCountChange?: (totalPending: number) => void;
  onOpenKnowledge?: () => void;
}

function formatTime(ts?: number): string {
  if (!ts) return '-';
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function formatYuan(val: number): string {
  const num = Number(val) || 0;
  if (num >= 10_000) return `¥${(num / 10_000).toFixed(2)}万`;
  return `¥${num.toFixed(0)}`;
}

function createEmptyGapDraft() {
  return {
    name: '',
    dimensions: '',
    material: '',
    colors: '',
    installationInfo: '',
    shipFrom: '',
    shipTime: '',
    courier: '',
    freeShipping: '',
    afterSales: '',
    priceInfo: '',
    sellingPoints: '',
  };
}

export function DailyDigestView({
  onNotify,
  onPendingCountChange,
  onOpenKnowledge,
}: DailyDigestViewProps) {
  const todayStr = formatDateKey();
  const yesterdayStr = formatDateKey(Date.now() - 86_400_000);

  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [testingNotify, setTestingNotify] = useState(false);
  const [showConfig, setShowConfig] = useState(false);

  const [quickTags, setQuickTags] = useState<ProductFieldQuickTagsMap>(() =>
    normalizeClientQuickTags(DEFAULT_PRODUCT_FIELD_QUICK_TAGS),
  );
  const [tagManagerField, setTagManagerField] = useState<ProductQuickTagFieldKey | null>(null);
  const [quickTagsBusy, setQuickTagsBusy] = useState(false);

  const [editingGapLinkNo, setEditingGapLinkNo] = useState<string | null>(null);
  const [gapSaving, setGapSaving] = useState(false);
  const [gapDraft, setGapDraft] = useState(createEmptyGapDraft);

  const [config, setConfig] = useState<DailyDigestConfig>({
    enabled: true,
    runHour: 1,
    runMinute: 5,
    maxWarmupCandidatesPerStore: 12,
    maxFaqCandidatesPerStore: 8,
    minAskCount: 1,
    autoSkipExistingWarmups: true,
  });
  const [digests, setDigests] = useState<DailyDigestReport[]>([]);
  const [availableDates, setAvailableDates] = useState<string[]>([todayStr, yesterdayStr]);
  const [selectedDate, setSelectedDate] = useState<string>(todayStr);
  const [activeStoreId, setActiveStoreId] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<'all' | DailyCandidateStatus>('pending');
  const [pushToClients, setPushToClients] = useState(true);

  const [selectedWarmupIds, setSelectedWarmupIds] = useState<Record<string, boolean>>({});
  const [warmupTextEdits, setWarmupTextEdits] = useState<Record<string, string>>({});
  const [warmupCatEdits, setWarmupCatEdits] = useState<Record<string, string>>({});
  const [faqAnswerEdits, setFaqAnswerEdits] = useState<Record<string, string>>({});
  const [faqQuestionEdits, setFaqQuestionEdits] = useState<Record<string, string>>({});

  const loadDigests = useCallback(async () => {
    setLoading(true);
    try {
      const res = await cloudAdminApi.getDailyDigests();
      if (res.ok) {
        setConfig(res.config);
        setDigests(res.digests || []);
        if (res.availableDates?.length) {
          setAvailableDates(res.availableDates);
        }
        onPendingCountChange?.(res.totalPendingWarmups || 0);
        if (res.digests?.length) {
          setSelectedDate((prev) =>
            res.digests.some((d) => d.date === prev) ? prev : res.digests[0].date,
          );
        }
      } else {
        onNotify(res.error || '加载每日复盘列表失败', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '加载每日复盘列表失败', true);
    } finally {
      setLoading(false);
    }
  }, [onPendingCountChange, onNotify]);

  useEffect(() => {
    void loadDigests();
    void (async () => {
      try {
        const res = await cloudAdminApi.getProductQuickTags();
        if (res.ok && res.tags) {
          setQuickTags(normalizeClientQuickTags(res.tags));
        }
      } catch (err) {
        onNotify(err instanceof Error ? err.message : '加载商品快捷标签失败', true);
      }
    })();
  }, [loadDigests, onNotify]);

  const handleSaveFieldQuickTags = async (fieldKey: ProductQuickTagFieldKey, nextList: string[]) => {
    setQuickTagsBusy(true);
    try {
      const merged = { ...quickTags, [fieldKey]: nextList };
      const res = await cloudAdminApi.saveProductQuickTags({ tags: merged });
      if (res.ok && res.tags) {
        setQuickTags(normalizeClientQuickTags(res.tags));
        return true;
      }
      onNotify(res.error || '保存快捷标签失败', true);
      return false;
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '保存快捷标签失败', true);
      return false;
    } finally {
      setQuickTagsBusy(false);
    }
  };

  const handleAddQuickTag = async (fieldKey: ProductQuickTagFieldKey, tag: string) => {
    const clean = tag.trim();
    if (!clean) return false;
    const current = quickTags[fieldKey] || [];
    if (current.includes(clean)) return true;
    return handleSaveFieldQuickTags(fieldKey, [clean, ...current]);
  };

  const handleRemoveQuickTag = async (fieldKey: ProductQuickTagFieldKey, tag: string) => {
    const current = quickTags[fieldKey] || [];
    return handleSaveFieldQuickTags(
      fieldKey,
      current.filter((item) => item !== tag),
    );
  };

  const handleResetQuickTags = async (fieldKey?: ProductQuickTagFieldKey) => {
    setQuickTagsBusy(true);
    try {
      const res = await cloudAdminApi.saveProductQuickTags(
        fieldKey ? { resetField: fieldKey } : { reset: true },
      );
      if (res.ok && res.tags) {
        setQuickTags(normalizeClientQuickTags(res.tags));
        onNotify('已恢复默认快捷标签');
        return true;
      }
      onNotify(res.error || '恢复默认快捷标签失败', true);
      return false;
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '恢复默认快捷标签失败', true);
      return false;
    } finally {
      setQuickTagsBusy(false);
    }
  };

  const openGapQuickFill = (gap: MissingProductGapItem) => {
    if (editingGapLinkNo === gap.linkNo) {
      setEditingGapLinkNo(null);
      return;
    }
    setEditingGapLinkNo(gap.linkNo);
    setGapDraft({
      ...createEmptyGapDraft(),
      name: gap.liveTitle || `${gap.linkNo}商品`,
      priceInfo: gap.priceText ? `直播间到手约 ${gap.priceText}（以小黄车SKU为准）` : '',
    });
  };

  const handleSaveGapQuickFill = async (gap: MissingProductGapItem) => {
    if (!currentDigest || !activeStore) return;
    const hasAnyValue = [
      gapDraft.dimensions,
      gapDraft.material,
      gapDraft.colors,
      gapDraft.installationInfo,
      gapDraft.shipFrom,
      gapDraft.shipTime,
      gapDraft.courier,
      gapDraft.freeShipping,
      gapDraft.afterSales,
      gapDraft.priceInfo,
      gapDraft.sellingPoints,
    ].some((v) => v.trim().length > 0);
    if (!hasAnyValue) {
      onNotify('请至少补填一项商品参数再保存', true);
      return;
    }
    setGapSaving(true);
    try {
      const res = await cloudAdminApi.quickFillDailyProduct({
        date: currentDigest.date,
        storeId: activeStore.storeId,
        linkNo: gap.linkNo,
        douyinProductId: gap.productId,
        thumbnailUrl: gap.thumbnailUrl,
        ...gapDraft,
        pushToClients,
      });
      if (res.ok) {
        if (res.digests) setDigests(res.digests);
        onPendingCountChange?.(res.totalPendingWarmups || 0);
        setEditingGapLinkNo(null);
        setGapDraft(createEmptyGapDraft());
        onNotify(
          `已补齐「${activeStore.storeName}」${gap.linkNo} 参数并保存入库${
            res.pushedClients ? `，已增量下发至 ${res.pushedClients} 台在线中控` : ''
          }`,
        );
      } else {
        onNotify(res.error || '快捷补参保存失败', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '快捷补参保存失败', true);
    } finally {
      setGapSaving(false);
    }
  };

  const handleDisableWarmups = async (warmupIds: string[], label: string) => {
    if (!currentDigest || !activeStore || warmupIds.length === 0) return;
    setSubmitting(true);
    try {
      const res = await cloudAdminApi.decideDailyDigest({
        date: currentDigest.date,
        storeId: activeStore.storeId,
        disableWarmupIds: warmupIds,
        pushToClients,
      });
      if (res.ok) {
        if (res.digests) setDigests(res.digests);
        onNotify(
          `已停用${label}（共 ${res.disabledWarmupCount ?? warmupIds.length} 条）${
            res.pushedClients ? `，并已增量同步至 ${res.pushedClients} 台在线中控` : ''
          }`,
        );
      } else {
        onNotify(res.error || '停用暖场话术失败', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '停用暖场话术失败', true);
    } finally {
      setSubmitting(false);
    }
  };

  const handleTestNotify = async () => {
    const url = (config.notifyWebhookUrl || '').trim();
    if (!url) {
      onNotify('请先填写飞书 / 企业微信 / 钉钉 机器人 Webhook 地址', true);
      return;
    }
    setTestingNotify(true);
    try {
      const res = await cloudAdminApi.testDailyDigestNotify({
        date: selectedDate,
        webhookUrl: url,
        webhookType: config.notifyWebhookType || 'auto',
        adminBaseUrl:
          (config.notifyAdminBaseUrl || '').trim() ||
          (typeof window !== 'undefined' ? window.location.origin : ''),
      });
      if (res.config) setConfig(res.config);
      if (res.ok) {
        onNotify(`测试日报已成功推送（平台：${res.platform || 'auto'}，日期：${res.date || selectedDate}）`);
      } else {
        onNotify(`测试日报推送失败：${res.error || '请检查 Webhook 地址或机器人关键词安全设置'}`, true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '测试日报推送失败', true);
    } finally {
      setTestingNotify(false);
    }
  };

  const currentDigest = useMemo(
    () => digests.find((d) => d.date === selectedDate) || null,
    [digests, selectedDate],
  );

  useEffect(() => {
    if (!currentDigest || currentDigest.stores.length === 0) {
      setActiveStoreId('');
      return;
    }
    setActiveStoreId((prev) =>
      currentDigest.stores.some((s) => s.storeId === prev)
        ? prev
        : currentDigest.stores[0].storeId,
    );
  }, [currentDigest]);

  const activeStore = useMemo(
    () =>
      currentDigest?.stores.find((s) => s.storeId === activeStoreId) ||
      currentDigest?.stores[0] ||
      null,
    [currentDigest, activeStoreId],
  );

  // Reset inline gap drafts and candidate text edits when switching store or date
  useEffect(() => {
    setEditingGapLinkNo(null);
    setGapDraft(createEmptyGapDraft());
    setWarmupTextEdits({});
    setWarmupCatEdits({});
    setFaqAnswerEdits({});
    setFaqQuestionEdits({});
  }, [activeStore?.storeId, currentDigest?.date]);

  // Reset selected checkboxes when switching date or store
  useEffect(() => {
    if (!activeStore) {
      setSelectedWarmupIds({});
      return;
    }
    const next: Record<string, boolean> = {};
    for (const w of activeStore.warmupCandidates) {
      if (w.status === 'pending') next[w.id] = true;
    }
    setSelectedWarmupIds(next);
  }, [activeStore?.storeId, currentDigest?.date, currentDigest?.generatedAt]);

  const handleGenerate = async (targetDate = selectedDate) => {
    setGenerating(true);
    try {
      const res = await cloudAdminApi.generateDailyDigest(targetDate);
      if (res.ok && res.digest) {
        setDigests(res.digests || [res.digest]);
        setSelectedDate(res.digest.date);
        onPendingCountChange?.(res.totalPendingWarmups || 0);
        onNotify(
          `已生成 ${res.digest.date} 每日复盘：共筛出 ${res.digest.pendingWarmupCount} 条待审暖场、${res.digest.pendingFaqCount} 条待补 FAQ（已自动排除己方小号 ${res.digest.totalExcludedWarmupMessages} 条）`,
        );
      } else {
        onNotify(res.error || '生成每日复盘失败', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '生成每日复盘失败', true);
    } finally {
      setGenerating(false);
    }
  };

  const handleSaveConfig = async () => {
    setSavingConfig(true);
    try {
      const res = await cloudAdminApi.saveDailyDigestConfig(config);
      if (res.ok && res.config) {
        setConfig(res.config);
        setShowConfig(false);
        onNotify(
          res.config.enabled
            ? `已开启每日自动复盘（每天 ${String(res.config.runHour).padStart(2, '0')}:${String(res.config.runMinute).padStart(2, '0')} 自动汇总并推荐暖场）`
            : '已暂停每日自动复盘，仍可随时手动生成',
        );
      } else {
        onNotify(res.error || '保存定时规则失败', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '保存定时规则失败', true);
    } finally {
      setSavingConfig(false);
    }
  };

  const submitWarmupDecisions = async (
    actions: Array<{ id: string; action: 'accept' | 'dismiss'; text?: string; category?: string }>,
  ) => {
    if (!currentDigest || !activeStore || actions.length === 0) return;
    setSubmitting(true);
    try {
      const res = await cloudAdminApi.decideDailyDigest({
        date: currentDigest.date,
        storeId: activeStore.storeId,
        warmupActions: actions,
        pushToClients,
      });
      if (res.ok) {
        if (res.digests) setDigests(res.digests);
        onPendingCountChange?.(res.totalPendingWarmups || 0);
        const acceptCount = actions.filter((a) => a.action === 'accept').length;
        const dismissCount = actions.filter((a) => a.action === 'dismiss').length;
        if (acceptCount > 0) {
          onNotify(
            `已加入「${activeStore.storeName}」暖场库 ${res.addedWarmupCount} 条${res.skippedDuplicateCount > 0 ? `（跳过重复 ${res.skippedDuplicateCount} 条）` : ''}${res.pushedClients ? `，并同步下发至 ${res.pushedClients} 台在线中控` : ''}`,
          );
        } else if (dismissCount > 0) {
          onNotify(`已忽略 ${dismissCount} 条暖场推荐`);
        }
      } else {
        onNotify(res.error || '操作失败', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '提交暖场审核操作失败', true);
    } finally {
      setSubmitting(false);
    }
  };

  const submitFaqDecision = async (
    id: string,
    action: 'accept' | 'dismiss',
    question: string,
    answer: string,
    category: string,
    keywords: string[],
  ) => {
    if (!currentDigest || !activeStore) return;
    if (action === 'accept' && !answer.trim()) {
      onNotify('请先填写回复话术后再加入 FAQ 库', true);
      return;
    }
    setSubmitting(true);
    try {
      const res = await cloudAdminApi.decideDailyDigest({
        date: currentDigest.date,
        storeId: activeStore.storeId,
        faqActions: [{ id, action, question, answer, category, keywords }],
        pushToClients,
      });
      if (res.ok) {
        if (res.digests) setDigests(res.digests);
        onPendingCountChange?.(res.totalPendingWarmups || 0);
        if (action === 'accept') {
          onNotify(
            `已加入「${activeStore.storeName}」FAQ 库 ${res.addedFaqCount} 条${res.pushedClients ? `，并同步下发至 ${res.pushedClients} 台在线中控` : ''}`,
          );
        } else {
          onNotify('已忽略该条 FAQ 推荐');
        }
      } else {
        onNotify(res.error || '操作失败', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '提交 FAQ 审核操作失败', true);
    } finally {
      setSubmitting(false);
    }
  };

  const visibleWarmups = useMemo(() => {
    if (!activeStore) return [];
    if (statusFilter === 'all') return activeStore.warmupCandidates;
    return activeStore.warmupCandidates.filter((w) => w.status === statusFilter);
  }, [activeStore, statusFilter]);

  const pendingWarmupsInStore = useMemo(
    () => (activeStore?.warmupCandidates || []).filter((w) => w.status === 'pending'),
    [activeStore],
  );
  const selectedPendingIds = useMemo(
    () => pendingWarmupsInStore.filter((w) => selectedWarmupIds[w.id]).map((w) => w.id),
    [pendingWarmupsInStore, selectedWarmupIds],
  );

  const totalGmvAcrossStores = useMemo(
    () => (currentDigest?.stores || []).reduce((sum, s) => sum + (s.cumulativeGmvYuan || 0), 0),
    [currentDigest],
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Top Toolbar & Auto-Schedule Settings */}
      <div className="card">
        <div className="between" style={{ flexWrap: 'wrap', gap: 10 }}>
          <div>
            <div className="row wrap" style={{ gap: 8 }}>
              <CalendarCheck2 size={17} />
              <strong>每日自动复盘总结 &amp; 高频买家暖场推荐池</strong>
              <span className={`tag ${config.enabled ? 'ok' : ''}`}>
                <Clock size={11} />
                {config.enabled
                  ? `每天 ${String(config.runHour).padStart(2, '0')}:${String(config.runMinute).padStart(2, '0')} 自动汇总`
                  : '自动定时已暂停'}
              </span>
              {config.notifyWebhookUrl?.trim() && (
                <span className={`tag ${config.lastNotifyError ? 'amber' : 'ok'}`}>
                  <BellRing size={11} />
                  {config.lastNotifyError ? '机器人推送异常' : '已接入机器人日报推送'}
                </span>
              )}
            </div>
            <div className="muted" style={{ marginTop: 4 }}>
              自动按店铺汇总当日真实买家提问与成交表现，严格剔除己方小号、主播与福袋刷屏；筛出最热真实买家短问供你审核，勾选后一键加入对应店铺暖场库并下发全员。
            </div>
          </div>

          <div className="row wrap" style={{ gap: 8 }}>
            <select
              className="select"
              style={{ width: 138 }}
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
            >
              {availableDates.map((d) => {
                const existing = digests.find((x) => x.date === d);
                return (
                  <option key={d} value={d}>
                    {d}
                    {existing && existing.pendingWarmupCount > 0
                      ? ` (${existing.pendingWarmupCount}待审)`
                      : existing
                        ? ' (已生成)'
                        : ''}
                  </option>
                );
              })}
            </select>
            <button
              type="button"
              className={`btn ${selectedDate === todayStr ? 'primary' : ''}`}
              onClick={() => setSelectedDate(todayStr)}
            >
              今天
            </button>
            <button
              type="button"
              className={`btn ${selectedDate === yesterdayStr ? 'primary' : ''}`}
              onClick={() => setSelectedDate(yesterdayStr)}
            >
              昨天
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={generating || loading}
              onClick={() => void handleGenerate(selectedDate)}
            >
              <RefreshCw size={13} />
              <span>
                {generating
                  ? '正在汇总筛选...'
                  : currentDigest
                    ? '重新汇总该日复盘'
                    : '立即生成该日复盘'}
              </span>
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => setShowConfig((v) => !v)}
            >
              <Settings2 size={13} />
              <span>定时规则</span>
            </button>
            {onOpenKnowledge && (
              <button type="button" className="btn" onClick={onOpenKnowledge}>
                查看店铺暖场库
              </button>
            )}
          </div>
        </div>

        {showConfig && (
          <div className="subbox" style={{ marginTop: 12 }}>
            <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
              <strong>每日自动复盘定时与筛选规则</strong>
              <button
                type="button"
                className="btn primary"
                disabled={savingConfig}
                onClick={() => void handleSaveConfig()}
              >
                {savingConfig ? '保存中...' : '保存规则'}
              </button>
            </div>
            <div className="row wrap" style={{ gap: 14, marginTop: 10 }}>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={config.enabled}
                  onChange={(e) => setConfig((prev) => ({ ...prev, enabled: e.target.checked }))}
                />
                <span>开启每日自动总结与推荐</span>
              </label>

              <div className="row" style={{ gap: 6 }}>
                <span className="muted">每日执行时间</span>
                <select
                  className="select"
                  style={{ width: 82 }}
                  value={config.runHour}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, runHour: Number(e.target.value) }))
                  }
                >
                  {Array.from({ length: 24 }, (_, h) => (
                    <option key={h} value={h}>
                      {String(h).padStart(2, '0')} 点
                    </option>
                  ))}
                </select>
                <select
                  className="select"
                  style={{ width: 82 }}
                  value={config.runMinute}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, runMinute: Number(e.target.value) }))
                  }
                >
                  {[0, 5, 15, 30, 45].map((m) => (
                    <option key={m} value={m}>
                      {String(m).padStart(2, '0')} 分
                    </option>
                  ))}
                </select>
              </div>

              <div className="row" style={{ gap: 6 }}>
                <span className="muted">每店推荐条数</span>
                <select
                  className="select"
                  style={{ width: 92 }}
                  value={config.maxWarmupCandidatesPerStore}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      maxWarmupCandidatesPerStore: Number(e.target.value),
                    }))
                  }
                >
                  {[6, 10, 12, 16, 20].map((n) => (
                    <option key={n} value={n}>
                      最多 {n} 条
                    </option>
                  ))}
                </select>
              </div>

              <label className="check-row">
                <input
                  type="checkbox"
                  checked={config.autoSkipExistingWarmups}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      autoSkipExistingWarmups: e.target.checked,
                    }))
                  }
                />
                <span>自动跳过暖场库已有重复话术</span>
              </label>
            </div>
            <div className="muted" style={{ marginTop: 8, fontSize: 12 }}>
              提示：设置为 00:00~05:59 时，会在次日凌晨自动复盘「昨日全天」直播；设置为 06:00~23:59 时，会在当日到点复盘「今日」直播。所有推荐均需后台人工勾选确认才会写入正式暖场库。
            </div>

            <div
              style={{
                marginTop: 12,
                paddingTop: 12,
                borderTop: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                <div className="row wrap" style={{ gap: 6 }}>
                  <BellRing size={14} />
                  <strong>每日复盘自动推送到群机器人（飞书 / 企业微信 / 钉钉）</strong>
                </div>
                <button
                  type="button"
                  className="btn"
                  disabled={testingNotify || !config.notifyWebhookUrl?.trim()}
                  onClick={() => void handleTestNotify()}
                >
                  <Send size={13} />
                  <span>{testingNotify ? '推送测试中...' : '发送测试日报'}</span>
                </button>
              </div>
              <div className="row wrap" style={{ gap: 8 }}>
                <select
                  className="select"
                  style={{ width: 145 }}
                  value={config.notifyWebhookType || 'auto'}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      notifyWebhookType: e.target.value as DailyDigestWebhookType,
                    }))
                  }
                >
                  <option value="auto">自动识别平台</option>
                  <option value="feishu">飞书群机器人</option>
                  <option value="wecom">企业微信机器人</option>
                  <option value="dingtalk">钉钉群机器人</option>
                  <option value="generic">通用 Webhook JSON</option>
                </select>
                <input
                  className="input"
                  style={{ flex: 2, minWidth: 260 }}
                  placeholder="粘贴飞书 / 企业微信 / 钉钉群机器人 Webhook URL（留空则不推送）"
                  value={config.notifyWebhookUrl || ''}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, notifyWebhookUrl: e.target.value }))
                  }
                />
                <input
                  className="input"
                  style={{ flex: 1, minWidth: 180 }}
                  placeholder={`后台直达地址（默认 ${typeof window !== 'undefined' ? window.location.origin : 'http://服务器:3900'}）`}
                  value={config.notifyAdminBaseUrl || ''}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, notifyAdminBaseUrl: e.target.value }))
                  }
                />
              </div>
              <div className="row wrap muted" style={{ gap: 12, fontSize: 12 }}>
                <span>每次定时自动生成复盘后自动发往老板/运营群；飞书支持卡片，企微/钉钉支持 Markdown。</span>
                {config.lastNotifyAt ? (
                  <span>
                    最近推送：{formatTime(config.lastNotifyAt)}
                    {config.lastNotifyError ? `（失败：${config.lastNotifyError}）` : '（成功）'}
                  </span>
                ) : null}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Empty State when selected date hasn't been generated yet */}
      {!currentDigest && (
        <div className="card" style={{ textAlign: 'center', padding: '28px 18px' }}>
          <strong>{selectedDate} 暂未生成复盘总结</strong>
          <div className="muted" style={{ marginTop: 6 }}>
            点击下方按钮，系统将立即汇总 {selectedDate} 各店铺真实买家提问（自动排除己方小号、主播与福袋刷屏），一键筛出待审核暖场与待补 FAQ。
          </div>
          <div style={{ marginTop: 14 }}>
            <button
              type="button"
              className="btn primary"
              disabled={generating}
              onClick={() => void handleGenerate(selectedDate)}
            >
              <Sparkles size={14} />
              <span>{generating ? '正在生成复盘...' : `立即生成 ${selectedDate} 复盘与暖场推荐`}</span>
            </button>
          </div>
        </div>
      )}

      {/* Loaded Digest Content */}
      {currentDigest && (
        <>
          <div className="kpi-grid">
            <div className="kpi-card">
              <div className="kpi-num tone-amber">{currentDigest.pendingWarmupCount}</div>
              <div className="muted">待审核暖场推荐</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-num">{currentDigest.totalBuyerQuestions}</div>
              <div className="muted">真实买家有效提问</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-num tone-emerald">
                {currentDigest.totalExcludedWarmupMessages}
              </div>
              <div className="muted">已自动剔除己方小号发言</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-num">{currentDigest.pendingFaqCount}</div>
              <div className="muted">待补充高热 FAQ</div>
            </div>
            {(currentDigest.missingProductGapCount || 0) > 0 && (
              <div className="kpi-card">
                <div className="kpi-num tone-amber">{currentDigest.missingProductGapCount}</div>
                <div className="muted">热问缺参待补链接</div>
              </div>
            )}
            {(currentDigest.lowImpactWarmupCount || 0) > 0 && (
              <div className="kpi-card">
                <div className="kpi-num tone-danger">{currentDigest.lowImpactWarmupCount}</div>
                <div className="muted">低效待停用暖场</div>
              </div>
            )}
            {totalGmvAcrossStores > 0 && (
              <div className="kpi-card">
                <div className="kpi-num tone-blue">{formatYuan(totalGmvAcrossStores)}</div>
                <div className="muted">汇总累计成交额</div>
              </div>
            )}
          </div>

          {currentDigest.stores.length === 0 ? (
            <div className="card muted" style={{ padding: 20 }}>
              {currentDigest.date} 暂无已同步的真实买家弹幕或中控经营数据（请确认中控插件已登录并在直播间/中控台运行）。
            </div>
          ) : (
            <>
              {/* Store Selector Strip */}
              <div className="card" style={{ padding: '12px 14px' }}>
                <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                  <div className="row wrap" style={{ gap: 8 }}>
                    {currentDigest.stores.map((st) => {
                      const pendingCnt = st.warmupCandidates.filter(
                        (w) => w.status === 'pending',
                      ).length;
                      const isActive = activeStore?.storeId === st.storeId;
                      return (
                        <button
                          key={st.storeId}
                          type="button"
                          className={`btn ${isActive ? 'primary' : ''}`}
                          onClick={() => setActiveStoreId(st.storeId)}
                        >
                          <span>{st.storeName}</span>
                          {pendingCnt > 0 ? (
                            <span className="tag amber">{pendingCnt} 待审</span>
                          ) : (
                            <span className="tag ok">已清零</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  <span className="muted" style={{ fontSize: 12 }}>
                    {currentDigest.trigger === 'auto' ? '定时自动生成' : '手动生成'} ·{' '}
                    {formatTime(currentDigest.generatedAt)} · 操作人 {currentDigest.generatedBy}
                  </span>
                </div>
              </div>

              {activeStore && (
                <>
                  {/* Store Daily Review Card */}
                  <div className="card">
                    <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                      <div className="row wrap" style={{ gap: 8 }}>
                        <strong>「{activeStore.storeName}」{currentDigest.date} 自动复盘结论</strong>
                        <span className="tag ok">
                          <ShieldCheck size={12} />
                          已排除己方小号 {activeStore.excludedWarmupAccountCount} 条
                        </span>
                        {activeStore.excludedAnchorCount > 0 && (
                          <span className="tag">
                            排除主播/管理 {activeStore.excludedAnchorCount} 条
                          </span>
                        )}
                        {activeStore.excludedSpamCount > 0 && (
                          <span className="tag">
                            排除福袋/刷屏 {activeStore.excludedSpamCount} 条
                          </span>
                        )}
                      </div>
                      <span className="muted" style={{ fontSize: 12 }}>
                        真实买家互动 {activeStore.totalBuyerComments} 条 · 提问{' '}
                        {activeStore.totalBuyerQuestions} 条 · FAQ 命中率{' '}
                        {Math.round(activeStore.faqHitRate * 100)}%
                      </span>
                    </div>

                    <div style={{ marginTop: 10, fontWeight: 600 }}>
                      {activeStore.summaryHeadline}
                    </div>

                    {activeStore.highlights.length > 0 && (
                      <div className="col" style={{ gap: 4, marginTop: 8 }}>
                        {activeStore.highlights.map((item, idx) => (
                          <div key={idx} className="muted">
                            • {item}
                          </div>
                        ))}
                      </div>
                    )}

                    {activeStore.actionItems.length > 0 && (
                      <div className="col" style={{ gap: 4, marginTop: 8 }}>
                        {activeStore.actionItems.map((item, idx) => (
                          <div key={idx} style={{ fontSize: 13 }}>
                            → {item}
                          </div>
                        ))}
                      </div>
                    )}

                    {(activeStore.hotMentionedLinks.length > 0 ||
                      activeStore.topTopics.length > 0) && (
                      <div className="row wrap" style={{ gap: 6, marginTop: 10 }}>
                        {activeStore.hotMentionedLinks.map((lnk) => (
                          <span
                            key={lnk.linkNo}
                            className="tag q"
                            title={lnk.title || lnk.linkNo}
                          >
                            {lnk.linkNo} · 提 {lnk.mentionCount} 次
                            {lnk.lookCount > 0 ? ` / 求看 ${lnk.lookCount}` : ''}
                          </span>
                        ))}
                        {activeStore.topTopics.slice(0, 5).map((tp) => (
                          <span key={tp.topic} className="tag">
                            {tp.topic} · {tp.count}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Hot Mentioned Products with Missing AI Parameters (10s Quick Fill) */}
                  {(activeStore.missingProductGaps || []).length > 0 && (
                    <div className="card">
                      <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                        <div>
                          <div className="row wrap" style={{ gap: 6 }}>
                            <AlertTriangle size={15} className="tone-amber" />
                            <strong>
                              热问链接参数缺失提醒 · 10 秒快捷补齐给 AI (
                              {activeStore.missingProductGaps!.length} 款)
                            </strong>
                          </div>
                          <div className="muted" style={{ marginTop: 2 }}>
                            以下链接当日被真实买家高频提及或未命中 FAQ，但店铺商品库缺少尺寸/材质/颜色/安装/发货等关键参数；补齐后自动增量下发，AI 答疑立即可用。
                          </div>
                        </div>
                      </div>

                      <div className="col" style={{ gap: 10, marginTop: 12 }}>
                        {activeStore.missingProductGaps!.map((gap) => {
                          const isEditing = editingGapLinkNo === gap.linkNo;
                          const renderGapQuickField = (
                            fieldKey: ProductQuickTagFieldKey,
                            val: string,
                            onChange: (nextVal: string) => void,
                          ) => {
                            const meta = PRODUCT_QUICK_TAG_FIELD_MAP[fieldKey];
                            return (
                              <QuickTagFieldInput
                                key={fieldKey}
                                fieldKey={fieldKey}
                                label={meta.label}
                                value={val}
                                placeholder={meta.placeholder}
                                tags={quickTags[fieldKey] || []}
                                joiner={meta.joiner}
                                onChange={onChange}
                                onAddTag={handleAddQuickTag}
                                onRemoveTag={handleRemoveQuickTag}
                                onOpenManager={(fk) => setTagManagerField(fk)}
                              />
                            );
                          };
                          return (
                            <div key={gap.linkNo} className="subbox">
                              <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                                <div className="row wrap" style={{ gap: 8, flex: 1, minWidth: 260 }}>
                                  {gap.thumbnailUrl && (
                                    <img
                                      src={gap.thumbnailUrl}
                                      alt={gap.linkNo}
                                      style={{
                                        width: 38,
                                        height: 38,
                                        borderRadius: 6,
                                        objectFit: 'cover',
                                        border: '1px solid var(--border-subtle)',
                                      }}
                                    />
                                  )}
                                  <div className="col" style={{ gap: 3 }}>
                                    <div className="row wrap" style={{ gap: 6 }}>
                                      <span className="tag q">{gap.linkNo}</span>
                                      <strong>{gap.liveTitle || `${gap.linkNo}商品`}</strong>
                                      {gap.priceText && (
                                        <span className="tag ok">{gap.priceText}</span>
                                      )}
                                      <span className="tag">
                                        提及 {gap.mentionCount} 次
                                        {gap.lookCount > 0 ? ` · 求看 ${gap.lookCount}` : ''}
                                      </span>
                                    </div>
                                    <div className="row wrap" style={{ gap: 5 }}>
                                      <span className="muted" style={{ fontSize: 12 }}>
                                        缺失参数：
                                      </span>
                                      {gap.missingFields.map((mf) => (
                                        <span key={mf} className="tag amber">
                                          缺 {mf}
                                        </span>
                                      ))}
                                    </div>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  className={`btn ${isEditing ? '' : 'primary'}`}
                                  onClick={() => openGapQuickFill(gap)}
                                >
                                  <PackagePlus size={13} />
                                  <span>{isEditing ? '收起补参' : '10秒快捷补齐'}</span>
                                </button>
                              </div>

                              {gap.unmatchedSampleQuestions.length > 0 && (
                                <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
                                  买家真问样本：{gap.unmatchedSampleQuestions.join(' ｜ ')}
                                </div>
                              )}

                              {isEditing && (
                                <div
                                  style={{
                                    marginTop: 10,
                                    paddingTop: 10,
                                    borderTop: '1px solid var(--border-subtle)',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: 10,
                                  }}
                                >
                                  <div className="grid-2" style={{ gap: 10 }}>
                                    <div>
                                      <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>
                                        商品名称
                                      </div>
                                      <input
                                        className="input"
                                        value={gapDraft.name}
                                        onChange={(e) =>
                                          setGapDraft((prev) => ({ ...prev, name: e.target.value }))
                                        }
                                        placeholder="商品名称"
                                      />
                                    </div>
                                    {renderGapQuickField('dimensions', gapDraft.dimensions, (v) =>
                                      setGapDraft((prev) => ({ ...prev, dimensions: v })),
                                    )}
                                    {renderGapQuickField('material', gapDraft.material, (v) =>
                                      setGapDraft((prev) => ({ ...prev, material: v })),
                                    )}
                                    {renderGapQuickField('colors', gapDraft.colors, (v) =>
                                      setGapDraft((prev) => ({ ...prev, colors: v })),
                                    )}
                                    {renderGapQuickField(
                                      'installationInfo',
                                      gapDraft.installationInfo,
                                      (v) =>
                                        setGapDraft((prev) => ({ ...prev, installationInfo: v })),
                                    )}
                                    {renderGapQuickField('shipFrom', gapDraft.shipFrom, (v) =>
                                      setGapDraft((prev) => ({ ...prev, shipFrom: v })),
                                    )}
                                    {renderGapQuickField('shipTime', gapDraft.shipTime, (v) =>
                                      setGapDraft((prev) => ({ ...prev, shipTime: v })),
                                    )}
                                    {renderGapQuickField('courier', gapDraft.courier, (v) =>
                                      setGapDraft((prev) => ({ ...prev, courier: v })),
                                    )}
                                    {renderGapQuickField('freeShipping', gapDraft.freeShipping, (v) =>
                                      setGapDraft((prev) => ({ ...prev, freeShipping: v })),
                                    )}
                                    {renderGapQuickField('afterSales', gapDraft.afterSales, (v) =>
                                      setGapDraft((prev) => ({ ...prev, afterSales: v })),
                                    )}
                                    <div>
                                      <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>
                                        价格 / 优惠口径
                                      </div>
                                      <input
                                        className="input"
                                        value={gapDraft.priceInfo}
                                        onChange={(e) =>
                                          setGapDraft((prev) => ({
                                            ...prev,
                                            priceInfo: e.target.value,
                                          }))
                                        }
                                        placeholder="如：直播间到手约 299 元（以小黄车 SKU 为准）"
                                      />
                                    </div>
                                    <div>
                                      <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>
                                        核心卖点
                                      </div>
                                      <input
                                        className="input"
                                        value={gapDraft.sellingPoints}
                                        onChange={(e) =>
                                          setGapDraft((prev) => ({
                                            ...prev,
                                            sellingPoints: e.target.value,
                                          }))
                                        }
                                        placeholder="如：北美黑胡桃全实木、加粗挂杆承重稳固"
                                      />
                                    </div>
                                  </div>
                                  <div className="row wrap" style={{ justifyContent: 'flex-end', gap: 8 }}>
                                    <button
                                      type="button"
                                      className="btn"
                                      disabled={gapSaving}
                                      onClick={() => setEditingGapLinkNo(null)}
                                    >
                                      取消
                                    </button>
                                    <button
                                      type="button"
                                      className="btn primary"
                                      disabled={gapSaving}
                                      onClick={() => void handleSaveGapQuickFill(gap)}
                                    >
                                      {gapSaving
                                        ? '保存下发中...'
                                        : pushToClients
                                          ? '保存入库并增量下发全员'
                                          : '保存到店铺商品库'}
                                    </button>
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Warmup 90s Trigger Effectiveness & Low-Impact Cleanup */}
                  {(activeStore.warmupEffectiveness || []).length > 0 && (() => {
                    const effList = activeStore.warmupEffectiveness || [];
                    const lowImpactDisableIds = effList
                      .filter(
                        (e) =>
                          e.verdict === 'low_impact' &&
                          e.inLibraryWarmupId &&
                          e.enabledInLibrary !== false,
                      )
                      .map((e) => e.inLibraryWarmupId as string);
                    return (
                      <div className="card">
                        <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                          <div>
                            <div className="row wrap" style={{ gap: 6 }}>
                              <Flame size={15} className="tone-amber" />
                              <strong>
                                暖场话术「90 秒撬动效果榜」&amp; 低效一键停用 ({effList.length} 条)
                              </strong>
                            </div>
                            <div className="muted" style={{ marginTop: 2 }}>
                              统计每条暖场发出后 90 秒内是否成功引发真实买家互动（已严格排除己方小号/主播/福袋）及 180 秒内出单波动；连发无效的暖场可直接一键停用。
                            </div>
                          </div>
                          {lowImpactDisableIds.length > 0 && (
                            <button
                              type="button"
                              className="btn danger"
                              disabled={submitting}
                              onClick={() =>
                                void handleDisableWarmups(
                                  lowImpactDisableIds,
                                  `全部低效暖场`,
                                )
                              }
                            >
                              <Trash2 size={13} />
                              <span>一键停用全部低效暖场 ({lowImpactDisableIds.length})</span>
                            </button>
                          )}
                        </div>

                        <div className="col" style={{ gap: 8, marginTop: 12 }}>
                          {effList.map((eff) => {
                            const canDisable =
                              Boolean(eff.inLibraryWarmupId) && eff.enabledInLibrary !== false;
                            return (
                              <div key={eff.key} className="subbox">
                                <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                                  <div className="col" style={{ gap: 4, flex: 1, minWidth: 260 }}>
                                    <div className="row wrap" style={{ gap: 6 }}>
                                      <span
                                        className={`tag ${
                                          eff.verdict === 'high_impact'
                                            ? 'ok'
                                            : eff.verdict === 'low_impact'
                                              ? 'danger'
                                              : 'q'
                                        }`}
                                      >
                                        {eff.verdict === 'high_impact'
                                          ? '🔥 高效撬动'
                                          : eff.verdict === 'low_impact'
                                            ? '低效建议停用'
                                            : '效果正常'}
                                      </span>
                                      <strong>{eff.text}</strong>
                                      {eff.enabledInLibrary === false && (
                                        <span className="tag">已在库中停用</span>
                                      )}
                                    </div>
                                    <div className="row wrap muted" style={{ gap: 8, fontSize: 12 }}>
                                      <span>发出 {eff.sendCount} 次</span>
                                      <span>
                                        90秒撬动率{' '}
                                        <strong>{Math.round(eff.liftRate * 100)}%</strong> (
                                        {eff.triggeredSendCount}/{eff.sendCount})
                                      </span>
                                      <span>
                                        均引真客 {eff.avgBuyerRepliesPerSend.toFixed(1)} 条（含提问{' '}
                                        {eff.triggeredQuestionCount}）
                                      </span>
                                      {eff.triggeredOrderCount > 0 && (
                                        <span className="tag ok">
                                          180秒出单 +{eff.triggeredOrderCount} 单
                                          {eff.triggeredGmvYuan > 0
                                            ? ` · ${formatYuan(eff.triggeredGmvYuan)}`
                                            : ''}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                  {canDisable && eff.verdict === 'low_impact' && (
                                    <button
                                      type="button"
                                      className="btn danger"
                                      disabled={submitting}
                                      onClick={() =>
                                        void handleDisableWarmups(
                                          [eff.inLibraryWarmupId as string],
                                          `低效暖场「${eff.text.slice(0, 14)}」`,
                                        )
                                      }
                                    >
                                      停用该暖场
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })()}

                  {/* Warmup Recommendations Approval Pool */}
                  <div className="card">
                    <div className="between" style={{ flexWrap: 'wrap', gap: 10 }}>
                      <div>
                        <strong>
                          对应直播间高频真实提问 → 暖场话术推荐审核 ({activeStore.warmupCandidates.length} 条)
                        </strong>
                        <div className="muted" style={{ marginTop: 2 }}>
                          已按真实买家提问频次、独立买家数与高意向权重排序，支持直接微调措辞后勾选批量入库；未勾选不会自动进入暖场库。
                        </div>
                      </div>
                      <div className="row wrap" style={{ gap: 6 }}>
                        {(
                          [
                            ['pending', `待审核 (${pendingWarmupsInStore.length})`],
                            [
                              'accepted',
                              `已加入 (${activeStore.warmupCandidates.filter((w) => w.status === 'accepted').length})`,
                            ],
                            [
                              'dismissed',
                              `已忽略 (${activeStore.warmupCandidates.filter((w) => w.status === 'dismissed').length})`,
                            ],
                            ['all', `全部 (${activeStore.warmupCandidates.length})`],
                          ] as Array<['all' | DailyCandidateStatus, string]>
                        ).map(([k, label]) => (
                          <button
                            key={k}
                            type="button"
                            className={`btn ${statusFilter === k ? 'primary' : ''}`}
                            onClick={() => setStatusFilter(k)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {pendingWarmupsInStore.length > 0 && (
                      <div
                        className="between"
                        style={{
                          flexWrap: 'wrap',
                          gap: 8,
                          marginTop: 12,
                          paddingBottom: 10,
                          borderBottom: '1px solid var(--border-subtle)',
                        }}
                      >
                        <div className="row wrap" style={{ gap: 8 }}>
                          <button
                            type="button"
                            className="btn"
                            onClick={() => {
                              const all: Record<string, boolean> = {};
                              for (const w of pendingWarmupsInStore) all[w.id] = true;
                              setSelectedWarmupIds(all);
                            }}
                          >
                            全选待审 ({pendingWarmupsInStore.length})
                          </button>
                          <button
                            type="button"
                            className="btn"
                            onClick={() => setSelectedWarmupIds({})}
                          >
                            取消全选
                          </button>
                          <label className="check-row muted" style={{ fontSize: 12 }}>
                            <input
                              type="checkbox"
                              checked={pushToClients}
                              onChange={(e) => setPushToClients(e.target.checked)}
                            />
                            <span>加入后立即下发所有在线中控</span>
                          </label>
                        </div>

                        <div className="row wrap" style={{ gap: 8 }}>
                          <button
                            type="button"
                            className="btn"
                            disabled={submitting || selectedPendingIds.length === 0}
                            onClick={() =>
                              void submitWarmupDecisions(
                                selectedPendingIds.map((id) => ({ id, action: 'dismiss' })),
                              )
                            }
                          >
                            <XCircle size={13} />
                            <span>批量忽略 ({selectedPendingIds.length})</span>
                          </button>
                          <button
                            type="button"
                            className="btn primary"
                            disabled={submitting || selectedPendingIds.length === 0}
                            onClick={() =>
                              void submitWarmupDecisions(
                                selectedPendingIds.map((id) => {
                                  const item = activeStore.warmupCandidates.find((w) => w.id === id);
                                  return {
                                    id,
                                    action: 'accept',
                                    text: warmupTextEdits[id] ?? item?.text,
                                    category: warmupCatEdits[id] ?? item?.category,
                                  };
                                }),
                              )
                            }
                          >
                            <CheckCircle2 size={13} />
                            <span>
                              {submitting
                                ? '入库下发中...'
                                : `一键加入所选到「${activeStore.storeName}」暖场库 (${selectedPendingIds.length} 条)`}
                            </span>
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="col" style={{ gap: 10, marginTop: 12 }}>
                      {visibleWarmups.length === 0 ? (
                        <div className="muted" style={{ padding: '12px 4px' }}>
                          {statusFilter === 'pending'
                            ? '当前店铺今日暂无待审核暖场推荐（可能均已处理，或已全部存在于暖场库中）。'
                            : '当前筛选条件下暂无暖场推荐记录。'}
                        </div>
                      ) : (
                        visibleWarmups.map((cand) => {
                          const isPending = cand.status === 'pending';
                          const textVal = warmupTextEdits[cand.id] ?? cand.text;
                          const catVal = warmupCatEdits[cand.id] ?? cand.category;
                          return (
                            <div key={cand.id} className="subbox">
                              <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                                <div className="row wrap" style={{ gap: 8, flex: 1, minWidth: 260 }}>
                                  {isPending && (
                                    <input
                                      type="checkbox"
                                      checked={Boolean(selectedWarmupIds[cand.id])}
                                      onChange={(e) =>
                                        setSelectedWarmupIds((prev) => ({
                                          ...prev,
                                          [cand.id]: e.target.checked,
                                        }))
                                      }
                                      aria-label={`选择 ${cand.text}`}
                                    />
                                  )}
                                  <span
                                    className={`tag ${
                                      cand.status === 'accepted'
                                        ? 'ok'
                                        : cand.status === 'dismissed'
                                          ? ''
                                          : 'amber'
                                    }`}
                                  >
                                    {cand.status === 'accepted'
                                      ? '已加入暖场库'
                                      : cand.status === 'dismissed'
                                        ? '已忽略'
                                        : '待审核'}
                                  </span>
                                  {isPending ? (
                                    <>
                                      <input
                                        className="input"
                                        style={{ width: 110 }}
                                        value={catVal}
                                        onChange={(e) =>
                                          setWarmupCatEdits((prev) => ({
                                            ...prev,
                                            [cand.id]: e.target.value,
                                          }))
                                        }
                                        placeholder="分组"
                                      />
                                      <input
                                        className="input"
                                        style={{ flex: 1, minWidth: 220 }}
                                        value={textVal}
                                        onChange={(e) =>
                                          setWarmupTextEdits((prev) => ({
                                            ...prev,
                                            [cand.id]: e.target.value,
                                          }))
                                        }
                                      />
                                    </>
                                  ) : (
                                    <>
                                      <span className="tag q">{cand.category}</span>
                                      <strong>{cand.text}</strong>
                                    </>
                                  )}
                                </div>

                                <div className="row wrap" style={{ gap: 6 }}>
                                  {isPending ? (
                                    <>
                                      <button
                                        type="button"
                                        className="btn primary"
                                        disabled={submitting}
                                        onClick={() =>
                                          void submitWarmupDecisions([
                                            {
                                              id: cand.id,
                                              action: 'accept',
                                              text: textVal,
                                              category: catVal,
                                            },
                                          ])
                                        }
                                      >
                                        加入暖场库
                                      </button>
                                      <button
                                        type="button"
                                        className="btn"
                                        disabled={submitting}
                                        onClick={() =>
                                          void submitWarmupDecisions([
                                            { id: cand.id, action: 'dismiss' },
                                          ])
                                        }
                                      >
                                        忽略
                                      </button>
                                    </>
                                  ) : (
                                    <span className="muted" style={{ fontSize: 12 }}>
                                      {cand.decidedBy || '管理员'} · {formatTime(cand.decidedAt)}
                                    </span>
                                  )}
                                </div>
                              </div>

                              <div className="row wrap muted" style={{ gap: 8, marginTop: 6, fontSize: 12 }}>
                                <span className="tag q">真实买家问 {cand.askCount} 次</span>
                                <span className="tag">独立买家 {cand.uniqueBuyerCount} 人</span>
                                {cand.highIntentCount > 0 && (
                                  <span className="tag amber">高意向 {cand.highIntentCount}</span>
                                )}
                                {cand.mentionedLinkNos.map((ln) => (
                                  <span key={ln} className="tag">
                                    关联 {ln}
                                  </span>
                                ))}
                                <span>推荐分 {cand.score}</span>
                                {cand.rawSampleText !== cand.text && (
                                  <span>原话样本：{cand.rawSampleText}</span>
                                )}
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>

                  {/* Unmatched FAQ Recommendations Pool */}
                  {activeStore.faqCandidates.length > 0 && (
                    <div className="card">
                      <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                        <div>
                          <strong>
                            未命中 FAQ 的真实高频提问 → 推荐补充标准答复 ({activeStore.faqCandidates.length} 条)
                          </strong>
                          <div className="muted" style={{ marginTop: 2 }}>
                            若本场直播中主播或中控曾回复过该问题，系统已自动带出参考回复，核对后可一键加入该店铺 FAQ 并下发。
                          </div>
                        </div>
                      </div>

                      <div className="col" style={{ gap: 10, marginTop: 12 }}>
                        {activeStore.faqCandidates.map((faq) => {
                          const isPending = faq.status === 'pending';
                          const qVal = faqQuestionEdits[faq.id] ?? faq.question;
                          const aVal = faqAnswerEdits[faq.id] ?? faq.suggestedAnswer ?? '';
                          return (
                            <div key={faq.id} className="subbox">
                              <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                                <div className="row wrap" style={{ gap: 6 }}>
                                  <span
                                    className={`tag ${
                                      faq.status === 'accepted'
                                        ? 'ok'
                                        : faq.status === 'dismissed'
                                          ? ''
                                          : 'amber'
                                    }`}
                                  >
                                    {faq.status === 'accepted'
                                      ? '已加入 FAQ'
                                      : faq.status === 'dismissed'
                                        ? '已忽略'
                                        : '待补充'}
                                  </span>
                                  <span className="tag q">{faq.category}</span>
                                  <span className="tag">未命中 {faq.unmatchedCount} 次</span>
                                  {faq.mentionedLinkNos.map((ln) => (
                                    <span key={ln} className="tag">
                                      {ln}
                                    </span>
                                  ))}
                                </div>
                                {isPending ? (
                                  <div className="row" style={{ gap: 6 }}>
                                    <button
                                      type="button"
                                      className="btn primary"
                                      disabled={submitting}
                                      onClick={() =>
                                        void submitFaqDecision(
                                          faq.id,
                                          'accept',
                                          qVal,
                                          aVal,
                                          faq.category,
                                          faq.keywords,
                                        )
                                      }
                                    >
                                      加入 FAQ 并下发
                                    </button>
                                    <button
                                      type="button"
                                      className="btn"
                                      disabled={submitting}
                                      onClick={() =>
                                        void submitFaqDecision(
                                          faq.id,
                                          'dismiss',
                                          qVal,
                                          aVal,
                                          faq.category,
                                          faq.keywords,
                                        )
                                      }
                                    >
                                      忽略
                                    </button>
                                  </div>
                                ) : (
                                  <span className="muted" style={{ fontSize: 12 }}>
                                    {faq.decidedBy || '管理员'} · {formatTime(faq.decidedAt)}
                                  </span>
                                )}
                              </div>

                              {isPending ? (
                                <div className="col" style={{ gap: 6, marginTop: 8 }}>
                                  <input
                                    className="input"
                                    value={qVal}
                                    onChange={(e) =>
                                      setFaqQuestionEdits((prev) => ({
                                        ...prev,
                                        [faq.id]: e.target.value,
                                      }))
                                    }
                                    placeholder="FAQ 问题"
                                  />
                                  <input
                                    className="input"
                                    value={aVal}
                                    onChange={(e) =>
                                      setFaqAnswerEdits((prev) => ({
                                        ...prev,
                                        [faq.id]: e.target.value,
                                      }))
                                    }
                                    placeholder="填写标准答复话术（<=45字），例如：亲，具体看小黄车对应SKU说明~"
                                  />
                                </div>
                              ) : (
                                <div style={{ marginTop: 6 }}>
                                  <div>
                                    <strong>问：</strong>
                                    {faq.question}
                                  </div>
                                  {faq.suggestedAnswer && (
                                    <div className="muted" style={{ marginTop: 2 }}>
                                      答：{faq.suggestedAnswer}
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </>
      )}
      <QuickTagManagerModal
        open={tagManagerField !== null}
        initialFieldKey={tagManagerField || 'shipFrom'}
        quickTags={quickTags}
        saving={quickTagsBusy}
        onClose={() => setTagManagerField(null)}
        onUpdateFieldTags={handleSaveFieldQuickTags}
        onResetTags={handleResetQuickTags}
      />
    </div>
  );
}

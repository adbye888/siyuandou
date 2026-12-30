import React, { useEffect, useMemo, useState } from 'react';
import {
  createDefaultLiveAutomationConfig,
  DEFAULT_LIVE_DATA_ALERT_CONFIG,
  generateId,
  LIVE_DATA_METRIC_GROUPS,
  LIVE_DATA_METRIC_META,
  MAX_SECONDARY_METRICS,
  normalizeLiveAutomationConfig,
  SECONDARY_METRIC_PRESETS,
  type AssistantStateBundle,
  type AutoCommentGroup,
  type CloudOnlineOperator,
  type ConfigBundleImportMode,
  type ConfigBundleSectionKey,
  type LiveAutomationConfig,
  type LiveDataAlertConfig,
  type LiveDataMetricKey,
} from '@douyin-assistant/shared';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BarChart3,
  ClipboardPaste,
  Gift,
  MessageSquareText,
  Pin,
  PlaySquare,
  Plus,
  Radio,
  Save,
  Send,
  Trash2,
} from 'lucide-react';
import {
  flushPendingDraftsIntoConfig,
  parsePositiveIndicesText,
} from './liveAutomationDrafts';

export { flushPendingDraftsIntoConfig, parsePositiveIndicesText } from './liveAutomationDrafts';
export type {
  FlushPendingDraftsOptions,
  FlushPendingDraftsResult,
  PendingLiveAutomationDrafts,
} from './liveAutomationDrafts';

export interface LiveAutomationEditorProps {
  state: AssistantStateBundle;
  activeStoreName: string;
  onlineOperators: CloudOnlineOperator[];
  saving?: boolean;
  onChangeState: (next: AssistantStateBundle) => void;
  onCommitState?: (
    next: AssistantStateBundle,
    options?: {
      pushImmediately?: boolean;
      successMessage?: string;
      pushModeOverride?: ConfigBundleImportMode;
      pushSectionsOverride?: ConfigBundleSectionKey[];
      targetStoreId?: string;
      isDeletion?: boolean;
    },
  ) => Promise<boolean>;
  onNotify: (msg: string, err?: boolean) => void;
}

const INDEX_GRID_NUMBERS = Array.from({ length: 66 }, (_, i) => i + 1);
const MAX_COMMENT_CHARS = 50;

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

function safeClampInt(rawValue: string, min: number, max: number, fallback: number): number {
  const trimmed = rawValue.trim();
  if (!trimmed) return fallback;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

function safeClampNumber(
  rawValue: string,
  min: number,
  max: number,
  fallback: number,
  decimals = 0,
): number {
  if (decimals <= 0) return safeClampInt(rawValue, min, max, fallback);
  const trimmed = rawValue.trim();
  if (!trimmed) return fallback;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return fallback;
  const clamped = Math.min(max, Math.max(min, parsed));
  return Number(clamped.toFixed(decimals));
}

function hydrateEditableConfig(raw?: Partial<LiveAutomationConfig> | null): LiveAutomationConfig {
  const defaults = createDefaultLiveAutomationConfig();
  if (!raw || typeof raw !== 'object') return defaults;
  const normalizedBase = normalizeLiveAutomationConfig(raw);
  // Preserve raw in-progress comment lines while editing so clearing a line does not delete the input mid-keystroke.
  const editableGroups: AutoCommentGroup[] = Array.isArray(raw.commentGroups)
    ? raw.commentGroups.map((g, idx) => ({
        id: typeof g?.id === 'string' && g.id.trim() ? g.id : `cg_draft_${idx}`,
        name: typeof g?.name === 'string' ? g.name : '未命名分组',
        items: Array.isArray(g?.items) ? g.items.map((line) => String(line ?? '')) : [],
        updatedAt:
          typeof g?.updatedAt === 'number' && Number.isFinite(g.updatedAt)
            ? g.updatedAt
            : Date.now(),
      }))
    : normalizedBase.commentGroups;

  const activeGroupId =
    raw.autoComment?.activeGroupId &&
    editableGroups.some((g) => g.id === raw.autoComment?.activeGroupId)
      ? raw.autoComment.activeGroupId
      : editableGroups[0]?.id || '';

  return {
    ...normalizedBase,
    dataPanel: {
      ...normalizedBase.dataPanel,
      ...(typeof raw.dataPanel?.qianchuanAavid === 'string'
        ? { qianchuanAavid: raw.dataPanel.qianchuanAavid }
        : {}),
    },
    commentGroups: editableGroups,
    autoComment: {
      ...normalizedBase.autoComment,
      activeGroupId,
    },
  };
}

interface NumericFieldProps {
  value: number;
  min: number;
  max: number;
  decimals?: number;
  step?: number;
  onChangeValue: (next: number) => void;
  style?: React.CSSProperties;
  ariaLabel?: string;
}

function NumericField({
  value,
  min,
  max,
  decimals = 0,
  step,
  onChangeValue,
  style,
  ariaLabel,
}: NumericFieldProps) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => {
    setDraft((prev) => {
      const trimmed = prev.trim();
      if (trimmed !== '') {
        const parsed = Number(trimmed);
        if (Number.isFinite(parsed)) {
          const normalized =
            decimals > 0 ? Number(parsed.toFixed(decimals)) : Math.round(parsed);
          if (normalized === value) return prev;
        }
      }
      return String(value);
    });
  }, [value, decimals]);

  return (
    <input
      type="number"
      className="input"
      min={min}
      max={max}
      step={step}
      value={draft}
      aria-label={ariaLabel}
      style={style}
      onChange={(e) => {
        const nextRaw = e.target.value;
        setDraft(nextRaw);
        const trimmed = nextRaw.trim();
        if (!trimmed) return;
        const parsed = Number(trimmed);
        if (Number.isFinite(parsed) && parsed >= min && parsed <= max) {
          onChangeValue(decimals > 0 ? Number(parsed.toFixed(decimals)) : Math.round(parsed));
        }
      }}
      onBlur={() => {
        const clamped = safeClampNumber(draft, min, max, value, decimals);
        setDraft(String(clamped));
        if (clamped !== value) {
          onChangeValue(clamped);
        }
      }}
    />
  );
}

function matchesStoreName(opStoreName: string | undefined, targetStoreName: string): boolean {
  const a = String(opStoreName || '').trim().toLowerCase();
  const b = String(targetStoreName || '').trim().toLowerCase();
  if (!a || !b) return false;
  return a === b || a.includes(b) || b.includes(a);
}

export function LiveAutomationEditor({
  state,
  activeStoreName,
  onlineOperators,
  saving = false,
  onChangeState,
  onCommitState,
  onNotify,
}: LiveAutomationEditorProps) {
  const activeStore = useMemo(
    () => state.stores.find((s) => s.id === state.activeStoreId),
    [state.stores, state.activeStoreId],
  );

  const config = useMemo(
    () => hydrateEditableConfig(state.liveAutomationConfig ?? activeStore?.liveAutomationConfig),
    [state.liveAutomationConfig, activeStore?.liveAutomationConfig],
  );

  const [selectedGroupId, setSelectedGroupId] = useState<string>(
    () => config.autoComment.activeGroupId || config.commentGroups[0]?.id || '',
  );
  const [newGroupName, setNewGroupName] = useState('');
  const [renamingGroupId, setRenamingGroupId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [newItemText, setNewItemText] = useState('');
  const [bulkPasteOpen, setBulkPasteOpen] = useState(false);
  const [bulkPasteText, setBulkPasteText] = useState('');
  const [pinIndicesDraft, setPinIndicesDraft] = useState(() =>
    config.autoComment.autoPinIndices.join(', '),
  );
  const [manualIndicesDraft, setManualIndicesDraft] = useState('');
  const [manualProductIdDraft, setManualProductIdDraft] = useState('');

  // Reset transient editor fields when switching store
  useEffect(() => {
    const nextGroups = config.commentGroups;
    const nextDefault = config.autoComment.activeGroupId || nextGroups[0]?.id || '';
    setSelectedGroupId(nextDefault);
    setNewGroupName('');
    setRenamingGroupId(null);
    setRenameDraft('');
    setNewItemText('');
    setBulkPasteOpen(false);
    setBulkPasteText('');
    setManualIndicesDraft('');
    setManualProductIdDraft('');
  }, [state.activeStoreId]);

  // Keep selected group valid when groups change
  useEffect(() => {
    if (
      selectedGroupId &&
      config.commentGroups.some((g) => g.id === selectedGroupId)
    ) {
      return;
    }
    setSelectedGroupId(config.autoComment.activeGroupId || config.commentGroups[0]?.id || '');
  }, [config.commentGroups, config.autoComment.activeGroupId, selectedGroupId]);

  useEffect(() => {
    const draftNormalized = parsePositiveIndicesText(pinIndicesDraft)
      .sort((a, b) => a - b)
      .join(',');
    const cfgNormalized = config.autoComment.autoPinIndices.join(',');
    if (draftNormalized !== cfgNormalized) {
      setPinIndicesDraft(config.autoComment.autoPinIndices.join(', '));
    }
  }, [config.autoComment.autoPinIndices]);

  const buildNextState = (
    nextCfg: LiveAutomationConfig,
    normalizeNow: boolean,
  ): AssistantStateBundle => {
    const finalCfg = normalizeNow ? normalizeLiveAutomationConfig(nextCfg) : nextCfg;
    return {
      ...state,
      liveAutomationConfig: finalCfg,
      stores: state.stores.map((s) =>
        s.id === state.activeStoreId ? { ...s, liveAutomationConfig: finalCfg } : s,
      ),
    };
  };

  const updateConfig = (updater: (prev: LiveAutomationConfig) => LiveAutomationConfig) => {
    const nextCfg = updater(config);
    onChangeState(buildNextState(nextCfg, false));
  };

  const hasUncommittedCommentDraft = Boolean(
    newGroupName.trim() || newItemText.trim() || bulkPasteText.trim(),
  );

  const flushAndClearLocalDrafts = () => {
    const flushed = flushPendingDraftsIntoConfig(config, {
      selectedGroupId,
      newGroupName,
      newItemText,
      bulkPasteText,
      pinIndicesDraft,
    });
    if (flushed.createdGroupId) {
      setSelectedGroupId(flushed.nextSelectedGroupId);
    }
    setNewGroupName('');
    setNewItemText('');
    setBulkPasteText('');
    setBulkPasteOpen(false);
    setPinIndicesDraft(flushed.config.autoComment.autoPinIndices.join(', '));
    return flushed;
  };

  const handleCommitPendingDrafts = () => {
    const flushed = flushAndClearLocalDrafts();
    if (flushed.changed) {
      updateConfig(() => flushed.config);
      onNotify('已将输入框草稿加入发评列表，可立即保存下发');
      return;
    }
    if (flushed.ignoredDuplicateGroupName) {
      onNotify('同名发评组已存在，已忽略重复分组草稿');
    }
  };

  const handleSave = async (pushImmediately: boolean) => {
    const flushed = flushAndClearLocalDrafts();
    const nextState = buildNextState(flushed.config, true);
    if (onCommitState) {
      if (pushImmediately) {
        await onCommitState(nextState, {
          pushImmediately: true,
          pushSectionsOverride: ['liveAutomation'],
          pushModeOverride: 'overwrite',
          targetStoreId: state.activeStoreId,
          successMessage: `已保存「${activeStoreName}」中控自动化配置并立即下发`,
        });
      } else {
        await onCommitState(nextState, {
          pushImmediately: false,
          successMessage: `已保存「${activeStoreName}」中控自动化配置`,
        });
      }
      return;
    }
    onChangeState(nextState);
    onNotify(
      pushImmediately
        ? `已更新「${activeStoreName}」中控自动化配置`
        : `已保存「${activeStoreName}」中控自动化配置`,
    );
  };

  // --- Comment Groups Handlers ---
  const selectedGroup =
    config.commentGroups.find((g) => g.id === selectedGroupId) || config.commentGroups[0] || null;

  const handleCreateGroup = () => {
    const name = newGroupName.trim() || `发评话术组 ${config.commentGroups.length + 1}`;
    const created: AutoCommentGroup = {
      id: generateId('cg'),
      name,
      items: [],
      updatedAt: Date.now(),
    };
    const nextGroups = [...config.commentGroups, created];
    updateConfig((prev) => ({
      ...prev,
      commentGroups: nextGroups,
      autoComment: {
        ...prev.autoComment,
        activeGroupId: prev.autoComment.activeGroupId || created.id,
      },
    }));
    setSelectedGroupId(created.id);
    setNewGroupName('');
    onNotify(`已新建发评组「${name}」，编辑后请点击右上角保存或下发`);
  };

  const handleDeleteGroup = (groupId: string) => {
    const target = config.commentGroups.find((g) => g.id === groupId);
    const nextGroups = config.commentGroups.filter((g) => g.id !== groupId);
    updateConfig((prev) => ({
      ...prev,
      commentGroups: nextGroups,
      autoComment: {
        ...prev.autoComment,
        activeGroupId:
          prev.autoComment.activeGroupId === groupId
            ? nextGroups[0]?.id || ''
            : prev.autoComment.activeGroupId,
      },
    }));
    if (selectedGroupId === groupId) {
      setSelectedGroupId(nextGroups[0]?.id || '');
    }
    if (target) {
      onNotify(`已删除发评组「${target.name}」，记得点击保存生效`);
    }
  };

  const handleConfirmRenameGroup = () => {
    if (!renamingGroupId) return;
    const clean = renameDraft.trim();
    if (!clean) {
      onNotify('话术组名称不能为空', true);
      return;
    }
    updateConfig((prev) => ({
      ...prev,
      commentGroups: prev.commentGroups.map((g) =>
        g.id === renamingGroupId ? { ...g, name: clean, updatedAt: Date.now() } : g,
      ),
    }));
    setRenamingGroupId(null);
    setRenameDraft('');
  };

  const updateSelectedGroupItems = (nextItems: string[]) => {
    if (!selectedGroup) return;
    updateConfig((prev) => ({
      ...prev,
      commentGroups: prev.commentGroups.map((g) =>
        g.id === selectedGroup.id ? { ...g, items: nextItems, updatedAt: Date.now() } : g,
      ),
    }));
  };

  const handleAddCommentItem = () => {
    const clean = newItemText.trim();
    if (!clean) return;
    if (!selectedGroup) {
      const created: AutoCommentGroup = {
        id: generateId('cg'),
        name: '默认发评组',
        items: [clean],
        updatedAt: Date.now(),
      };
      updateConfig((prev) => ({
        ...prev,
        commentGroups: [created],
        autoComment: {
          ...prev.autoComment,
          activeGroupId: created.id,
        },
      }));
      setSelectedGroupId(created.id);
      setNewItemText('');
      return;
    }
    updateSelectedGroupItems([...selectedGroup.items, clean]);
    setNewItemText('');
  };

  const handleMoveCommentItem = (index: number, delta: -1 | 1) => {
    if (!selectedGroup) return;
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= selectedGroup.items.length) return;
    const next = [...selectedGroup.items];
    [next[index], next[targetIdx]] = [next[targetIdx], next[index]];
    updateSelectedGroupItems(next);
  };

  const handleTogglePinIndex = (oneBasedIndex: number) => {
    updateConfig((prev) => {
      const exists = prev.autoComment.autoPinIndices.includes(oneBasedIndex);
      const nextPins = exists
        ? prev.autoComment.autoPinIndices.filter((n) => n !== oneBasedIndex)
        : [...prev.autoComment.autoPinIndices, oneBasedIndex].sort((a, b) => a - b);
      return {
        ...prev,
        autoComment: {
          ...prev.autoComment,
          autoPinIndices: nextPins,
        },
      };
    });
  };

  const bulkPastePreview = useMemo(() => {
    const lines = bulkPasteText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const overLimit = lines
      .map((line, idx) => ({ lineNo: idx + 1, length: line.length }))
      .filter((entry) => entry.length > MAX_COMMENT_CHARS);
    return { lines, overLimit };
  }, [bulkPasteText]);

  const handleApplyBulkPaste = (mode: 'append' | 'replace') => {
    if (bulkPastePreview.lines.length === 0) {
      onNotify('请先粘贴至少一条非空发评话术（每行一条）', true);
      return;
    }
    if (!selectedGroup) {
      const created: AutoCommentGroup = {
        id: generateId('cg'),
        name: '默认发评组',
        items: bulkPastePreview.lines,
        updatedAt: Date.now(),
      };
      updateConfig((prev) => ({
        ...prev,
        commentGroups: [created],
        autoComment: {
          ...prev.autoComment,
          activeGroupId: created.id,
        },
      }));
      setSelectedGroupId(created.id);
    } else {
      const nextItems =
        mode === 'replace'
          ? bulkPastePreview.lines
          : [...selectedGroup.items, ...bulkPastePreview.lines];
      updateSelectedGroupItems(nextItems);
    }
    setBulkPasteText('');
    setBulkPasteOpen(false);
    onNotify(
      `已${mode === 'replace' ? '替换' : '追加'} ${bulkPastePreview.lines.length} 条发评话术${
        bulkPastePreview.overLimit.length > 0
          ? `（注意有 ${bulkPastePreview.overLimit.length} 条超过 50 字上限）`
          : ''
      }`,
    );
  };

  // --- Explain Carousel Handlers ---
  const handleToggleCarouselIndex = (idx: number) => {
    updateConfig((prev) => {
      const current = prev.explainCarousel.selectedIndices;
      const exists = current.includes(idx);
      const next = exists ? current.filter((n) => n !== idx) : [...current, idx];
      return {
        ...prev,
        explainCarousel: {
          ...prev.explainCarousel,
          selectedIndices: next,
        },
      };
    });
  };

  const handleApplyManualIndices = () => {
    const parsed = parsePositiveIndicesText(manualIndicesDraft, 200);
    if (parsed.length === 0) {
      onNotify('请输入有效的正整数序号，例如 1, 2, 4, 5', true);
      return;
    }
    updateConfig((prev) => ({
      ...prev,
      explainCarousel: {
        ...prev.explainCarousel,
        selectedIndices: parsed,
      },
    }));
    setManualIndicesDraft('');
    onNotify(`已按顺序编排 ${parsed.length} 个轮播序号`);
  };

  const handleToggleCarouselProductId = (productId: string) => {
    const clean = productId.trim();
    if (!clean) return;
    updateConfig((prev) => {
      const current = prev.explainCarousel.selectedProductIds;
      const exists = current.includes(clean);
      const next = exists ? current.filter((id) => id !== clean) : [...current, clean];
      return {
        ...prev,
        explainCarousel: {
          ...prev.explainCarousel,
          selectedProductIds: next,
        },
      };
    });
  };

  const handleAddManualProductId = () => {
    const clean = manualProductIdDraft.trim();
    if (!clean) return;
    if (!config.explainCarousel.selectedProductIds.includes(clean)) {
      handleToggleCarouselProductId(clean);
    }
    setManualProductIdDraft('');
  };

  // --- Data Panel & Qianchuan aavid Backfill ---
  const qianchuanSuggestions = useMemo(() => {
    const matched: CloudOnlineOperator[] = [];
    const others: CloudOnlineOperator[] = [];
    const seenMatched = new Set<string>();
    const seenOthers = new Set<string>();

    for (const op of onlineOperators) {
      const aavid = (op.detectedQianchuanAavid || '').trim();
      if (!aavid) continue;
      if (matchesStoreName(op.storeName, activeStoreName)) {
        if (!seenMatched.has(aavid)) {
          seenMatched.add(aavid);
          matched.push(op);
        }
      } else if (!seenOthers.has(aavid)) {
        seenOthers.add(aavid);
        others.push(op);
      }
    }
    return { matched, others };
  }, [onlineOperators, activeStoreName]);

  const handleFillAavidFromOperator = (op: CloudOnlineOperator) => {
    const aavid = (op.detectedQianchuanAavid || '').trim();
    if (!aavid) return;
    updateConfig((prev) => ({
      ...prev,
      dataPanel: {
        ...prev.dataPanel,
        qianchuanAavid: aavid,
      },
    }));
    onNotify(
      `已从在线中控「${op.displayName}」填入千川 aavid (${aavid})，请点击「保存并立即下发到当前店铺」生效`,
    );
  };

  const selectedSecondaryMetrics = useMemo<LiveDataMetricKey[]>(() => {
    const seen = new Set<LiveDataMetricKey>();
    const result: LiveDataMetricKey[] = [];
    for (const raw of config.dataPanel.secondaryMetrics || []) {
      if (!raw || !(raw in LIVE_DATA_METRIC_META) || seen.has(raw)) continue;
      seen.add(raw);
      result.push(raw);
      if (result.length >= MAX_SECONDARY_METRICS) break;
    }
    return result;
  }, [config.dataPanel.secondaryMetrics]);

  const handleToggleSecondaryMetric = (key: LiveDataMetricKey) => {
    updateConfig((prev) => {
      const current: LiveDataMetricKey[] = [];
      const seen = new Set<LiveDataMetricKey>();
      for (const raw of prev.dataPanel.secondaryMetrics || []) {
        if (!raw || !(raw in LIVE_DATA_METRIC_META) || seen.has(raw)) continue;
        seen.add(raw);
        current.push(raw);
        if (current.length >= MAX_SECONDARY_METRICS) break;
      }
      const exists = current.includes(key);
      if (exists) {
        return {
          ...prev,
          dataPanel: {
            ...prev.dataPanel,
            secondaryMetrics: current.filter((k) => k !== key),
          },
        };
      }
      if (current.length >= MAX_SECONDARY_METRICS) return prev;
      return {
        ...prev,
        dataPanel: {
          ...prev.dataPanel,
          secondaryMetrics: [...current, key],
        },
      };
    });
  };

  const handleMoveSecondaryMetricLeft = (idx: number) => {
    if (idx <= 0 || idx >= selectedSecondaryMetrics.length) return;
    const next = [...selectedSecondaryMetrics];
    [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
    updateConfig((prev) => ({
      ...prev,
      dataPanel: {
        ...prev.dataPanel,
        secondaryMetrics: next,
      },
    }));
  };

  const handleApplySecondaryPreset = (keys: readonly LiveDataMetricKey[]) => {
    updateConfig((prev) => ({
      ...prev,
      dataPanel: {
        ...prev.dataPanel,
        secondaryMetrics: [...keys],
      },
    }));
  };

  const totalCommentItems = config.commentGroups.reduce(
    (sum, g) => sum + g.items.filter((x) => x.trim().length > 0).length,
    0,
  );
  const totalOverLimitCount = config.commentGroups.reduce(
    (sum, g) => sum + g.items.filter((x) => x.trim().length > MAX_COMMENT_CHARS).length,
    0,
  );

  return (
    <div className="la-editor-root">
      {/* Sticky Summary & Save/Push Action Bar */}
      <div className="subbox la-action-banner">
        <div className="col" style={{ gap: 4 }}>
          <div className="row wrap" style={{ gap: 8 }}>
            <strong>「{activeStoreName}」中控自动化模板配置</strong>
            <span className="tag ok">发评组 {config.commentGroups.length} 组 / {totalCommentItems} 条</span>
            <span className="tag">
              讲解轮播{' '}
              {config.explainCarousel.selectionMode === 'by_index'
                ? `${config.explainCarousel.selectedIndices.length} 个序号`
                : `${config.explainCarousel.selectedProductIds.length} 个商品`}
            </span>
            <span className="tag">
              福袋上限 {config.autoLuckyBag.maxConcurrent} 个
            </span>
            {totalOverLimitCount > 0 && (
              <span className="tag danger">
                <AlertTriangle size={12} />
                {totalOverLimitCount} 条发评超 50 字
              </span>
            )}
          </div>
          <span className="muted">
            下发仅更新店铺模板与发评话术组，不会远程强行开启/关闭员工正在运行中的自动化开关或清空本场福袋勾选。
          </span>
        </div>
        <div className="row wrap" style={{ gap: 8 }}>
          <button
            type="button"
            className="btn"
            disabled={saving}
            onClick={() => void handleSave(false)}
          >
            <Save size={14} />
            <span>仅保存当前店铺配置</span>
          </button>
          <button
            type="button"
            className="btn success"
            disabled={saving}
            onClick={() => void handleSave(true)}
          >
            <Send size={14} />
            <span>{saving ? '保存下发中...' : '保存并立即下发到当前店铺'}</span>
          </button>
        </div>
      </div>

      {/* Section 1: 定时发评话术组管理 */}
      <div className="card">
        <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div className="row" style={{ gap: 8 }}>
            <MessageSquareText size={16} className="tone-blue" />
            <strong>一、定时发评话术组与默认规则</strong>
            <span className="muted">抖音中控台评论上限 50 字，超限条目将实时标红提醒</span>
          </div>
        </div>

        {hasUncommittedCommentDraft && (
          <div className="la-draft-alert" role="status">
            <div className="row" style={{ gap: 7, flex: 1, minWidth: 240 }}>
              <AlertTriangle size={15} style={{ flexShrink: 0 }} />
              <span>
                检测到输入框有尚未加入列表的发评草稿；若点击页面顶部「保存并立即远程下发」，草稿不会自动带上。
              </span>
            </div>
            <button
              type="button"
              className="btn amber"
              onClick={handleCommitPendingDrafts}
            >
              一键加入当前列表
            </button>
          </div>
        )}

        <div className="la-comment-split">
          {/* Left: Group List */}
          <div className="subbox la-group-sidebar">
            <div className="row" style={{ gap: 6 }}>
              <input
                className="input"
                placeholder="输入新发评组名称..."
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleCreateGroup();
                  }
                }}
              />
              <button type="button" className="btn primary" onClick={handleCreateGroup}>
                <Plus size={14} />
                <span>新建</span>
              </button>
            </div>

            {config.commentGroups.length === 0 ? (
              <div className="muted" style={{ padding: '12px 4px', fontSize: 12.5 }}>
                暂无发评话术组，先新建一个分组（如「主推逼单组」「福利引导组」）。
              </div>
            ) : (
              <div className="la-group-list">
                {config.commentGroups.map((group) => {
                  const isSelected = selectedGroup?.id === group.id;
                  const isDefault = config.autoComment.activeGroupId === group.id;
                  const validCount = group.items.filter((x) => x.trim().length > 0).length;
                  const overCount = group.items.filter(
                    (x) => x.trim().length > MAX_COMMENT_CHARS,
                  ).length;

                  return (
                    <div
                      key={group.id}
                      className={`la-group-card ${isSelected ? 'active' : ''}`}
                      onClick={() => setSelectedGroupId(group.id)}
                    >
                      <div className="between" style={{ gap: 6 }}>
                        <strong className="la-group-title">{group.name}</strong>
                        <span className="tag">{validCount} 条</span>
                      </div>
                      <div className="row wrap" style={{ gap: 6, marginTop: 4 }}>
                        {isDefault ? (
                          <span className="tag ok">默认启用组</span>
                        ) : (
                          <button
                            type="button"
                            className="btn"
                            style={{ padding: '2px 7px', fontSize: 11.5 }}
                            onClick={(e) => {
                              e.stopPropagation();
                              updateConfig((prev) => ({
                                ...prev,
                                autoComment: { ...prev.autoComment, activeGroupId: group.id },
                              }));
                            }}
                          >
                            设为默认
                          </button>
                        )}
                        {overCount > 0 && <span className="tag danger">超长 {overCount}</span>}
                        <button
                          type="button"
                          className="btn"
                          style={{ padding: '2px 7px', fontSize: 11.5 }}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedGroupId(group.id);
                            setRenamingGroupId(group.id);
                            setRenameDraft(group.name);
                          }}
                        >
                          重命名
                        </button>
                        <button
                          type="button"
                          className="btn danger"
                          style={{ padding: '2px 7px', fontSize: 11.5 }}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteGroup(group.id);
                          }}
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right: Active Group Editor */}
          <div className="subbox la-group-detail">
            {!selectedGroup ? (
              <div className="muted" style={{ padding: 18 }}>
                请在左侧新建或选择一个发评话术组开始编辑话术，也可直接点击下方快捷新建。
                <div className="row" style={{ gap: 8, marginTop: 10 }}>
                  <input
                    className="input"
                    placeholder="输入首条发评话术直接创建默认组..."
                    value={newItemText}
                    onChange={(e) => setNewItemText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddCommentItem();
                      }
                    }}
                  />
                  <button type="button" className="btn primary" onClick={handleAddCommentItem}>
                    创建并添加
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                  {renamingGroupId === selectedGroup.id ? (
                    <div className="row" style={{ gap: 6, flex: 1 }}>
                      <input
                        className="input"
                        value={renameDraft}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleConfirmRenameGroup();
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="btn primary"
                        onClick={handleConfirmRenameGroup}
                      >
                        确定
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          setRenamingGroupId(null);
                          setRenameDraft('');
                        }}
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <div className="row wrap" style={{ gap: 8 }}>
                      <strong>当前编辑：{selectedGroup.name}</strong>
                      <span className="tag">{selectedGroup.items.length} 条</span>
                    </div>
                  )}

                  <button
                    type="button"
                    className={`btn ${bulkPasteOpen ? 'primary' : ''}`}
                    onClick={() => setBulkPasteOpen((prev) => !prev)}
                  >
                    <ClipboardPaste size={13} />
                    <span>{bulkPasteOpen ? '收起批量按行粘贴' : '批量按行粘贴导入'}</span>
                  </button>
                </div>

                {bulkPasteOpen && (
                  <div className="la-bulk-paste-box">
                    <textarea
                      className="textarea"
                      rows={5}
                      placeholder="每行粘贴一条定时发评话术（保存/导入时会自动剔除空行，建议单条不超过 50 字）"
                      value={bulkPasteText}
                      onChange={(e) => setBulkPasteText(e.target.value)}
                    />
                    <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                      <div className="row wrap" style={{ gap: 8, fontSize: 12 }}>
                        <span className="muted">
                          已识别有效话术 <strong>{bulkPastePreview.lines.length}</strong> 条
                        </span>
                        {bulkPastePreview.overLimit.length > 0 && (
                          <span className="la-char-over">
                            超 50 字提醒：
                            {bulkPastePreview.overLimit
                              .slice(0, 6)
                              .map((x) => `第${x.lineNo}行(${x.length}/50)`)
                              .join('、')}
                            {bulkPastePreview.overLimit.length > 6 ? ' 等' : ''}
                          </span>
                        )}
                      </div>
                      <div className="row" style={{ gap: 6 }}>
                        <button
                          type="button"
                          className="btn primary"
                          onClick={() => handleApplyBulkPaste('append')}
                        >
                          追加到当前组
                        </button>
                        <button
                          type="button"
                          className="btn amber"
                          onClick={() => handleApplyBulkPaste('replace')}
                        >
                          覆盖当前组全部条目
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                <div className="la-comment-items">
                  {selectedGroup.items.length === 0 ? (
                    <div className="muted" style={{ padding: '10px 4px', fontSize: 12.5 }}>
                      当前发评组暂无话术，在下方输入框逐条添加或点右上角「批量按行粘贴导入」。
                    </div>
                  ) : (
                    selectedGroup.items.map((item, idx) => {
                      const lineNo = idx + 1;
                      const charLen = item.trim().length;
                      const isOver = charLen > MAX_COMMENT_CHARS;
                      const isPinned = config.autoComment.autoPinIndices.includes(lineNo);

                      return (
                        <div key={`${selectedGroup.id}-${idx}`} className="la-comment-row">
                          <span className="la-line-index">#{lineNo}</span>
                          <input
                            className={`input ${isOver ? 'la-input-over' : ''}`}
                            value={item}
                            placeholder="输入发评内容（建议 50 字以内）"
                            onChange={(e) => {
                              const nextItems = selectedGroup.items.map((v, i) =>
                                i === idx ? e.target.value : v,
                              );
                              updateSelectedGroupItems(nextItems);
                            }}
                          />
                          <span
                            className={`la-char-count ${isOver ? 'over' : ''}`}
                            title={
                              isOver
                                ? `已超出抖音 50 字评论上限 ${charLen - MAX_COMMENT_CHARS} 字`
                                : '当前字数 / 50 字上限'
                            }
                          >
                            {charLen}/{MAX_COMMENT_CHARS}
                          </span>
                          <button
                            type="button"
                            className={`btn ${isPinned ? 'primary' : ''}`}
                            style={{ padding: '4px 8px', fontSize: 11.5 }}
                            title="发送该序号评论时自动勾选「发布后置顶」"
                            onClick={() => handleTogglePinIndex(lineNo)}
                          >
                            <Pin size={12} />
                            <span>{isPinned ? '已置顶' : '置顶'}</span>
                          </button>
                          <button
                            type="button"
                            className="btn"
                            style={{ padding: '4px 6px' }}
                            disabled={idx === 0}
                            title="上移"
                            onClick={() => handleMoveCommentItem(idx, -1)}
                          >
                            <ArrowUp size={12} />
                          </button>
                          <button
                            type="button"
                            className="btn"
                            style={{ padding: '4px 6px' }}
                            disabled={idx === selectedGroup.items.length - 1}
                            title="下移"
                            onClick={() => handleMoveCommentItem(idx, 1)}
                          >
                            <ArrowDown size={12} />
                          </button>
                          <button
                            type="button"
                            className="btn danger"
                            style={{ padding: '4px 6px' }}
                            title="删除该条话术"
                            onClick={() =>
                              updateSelectedGroupItems(
                                selectedGroup.items.filter((_, i) => i !== idx),
                              )
                            }
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>

                {/* Add new comment item */}
                <div className="la-comment-add-row">
                  <input
                    className={`input ${newItemText.trim().length > MAX_COMMENT_CHARS ? 'la-input-over' : ''}`}
                    placeholder="新增一条发评话术，按回车快速添加..."
                    value={newItemText}
                    onChange={(e) => setNewItemText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddCommentItem();
                      }
                    }}
                  />
                  <span
                    className={`la-char-count ${
                      newItemText.trim().length > MAX_COMMENT_CHARS ? 'over' : ''
                    }`}
                  >
                    {newItemText.trim().length}/{MAX_COMMENT_CHARS}
                  </span>
                  <button type="button" className="btn primary" onClick={handleAddCommentItem}>
                    <Plus size={14} />
                    <span>添加</span>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>

        {/* Auto comment timing & order defaults */}
        <div className="subbox">
          <div className="la-form-grid-4">
            <label className="la-field">
              <span>单条发评间隔（5~600 秒）</span>
              <NumericField
                value={config.autoComment.intervalSec}
                min={5}
                max={600}
                ariaLabel="单条发评间隔秒数"
                onChangeValue={(intervalSec) =>
                  updateConfig((prev) => ({
                    ...prev,
                    autoComment: { ...prev.autoComment, intervalSec },
                  }))
                }
              />
            </label>
            <label className="la-field">
              <span>一轮循环等待（5~1800 秒）</span>
              <NumericField
                value={config.autoComment.cycleIntervalSec}
                min={5}
                max={1800}
                ariaLabel="循环间隔秒数"
                onChangeValue={(cycleIntervalSec) =>
                  updateConfig((prev) => ({
                    ...prev,
                    autoComment: { ...prev.autoComment, cycleIntervalSec },
                  }))
                }
              />
            </label>
            <label className="la-field">
              <span>发评顺序</span>
              <select
                className="select"
                value={config.autoComment.order}
                onChange={(e) =>
                  updateConfig((prev) => ({
                    ...prev,
                    autoComment: {
                      ...prev.autoComment,
                      order: e.target.value === 'random' ? 'random' : 'sequential',
                    },
                  }))
                }
              >
                <option value="sequential">按序发评</option>
                <option value="random">随机不重复发评</option>
              </select>
            </label>
            <label className="la-field">
              <span>默认自动置顶序号（1-based，逗号分隔）</span>
              <input
                className="input"
                placeholder="例如：1, 3"
                value={pinIndicesDraft}
                onChange={(e) => {
                  const raw = e.target.value;
                  setPinIndicesDraft(raw);
                  const parsed = parsePositiveIndicesText(raw).sort((a, b) => a - b);
                  updateConfig((prev) => ({
                    ...prev,
                    autoComment: { ...prev.autoComment, autoPinIndices: parsed },
                  }));
                }}
                onBlur={() => {
                  const parsed = parsePositiveIndicesText(pinIndicesDraft).sort((a, b) => a - b);
                  setPinIndicesDraft(parsed.join(', '));
                  if (parsed.join(',') !== config.autoComment.autoPinIndices.join(',')) {
                    updateConfig((prev) => ({
                      ...prev,
                      autoComment: { ...prev.autoComment, autoPinIndices: parsed },
                    }));
                  }
                }}
              />
            </label>
          </div>
          <label className="la-checkbox-row" style={{ marginTop: 10 }}>
            <input
              type="checkbox"
              checked={config.autoComment.persistent}
              onChange={(e) =>
                updateConfig((prev) => ({
                  ...prev,
                  autoComment: { ...prev.autoComment, persistent: e.target.checked },
                }))
              }
            />
            <span>跨场次常驻（下一场进入新直播间时默认保持上次自动发评开关状态）</span>
          </label>
        </div>
      </div>

      {/* Section 2: 默认自动讲解轮播配置 */}
      <div className="card">
        <div className="row" style={{ gap: 8 }}>
          <PlaySquare size={16} className="tone-blue" />
          <strong>二、默认自动讲解轮播配置</strong>
          <span className="muted">支持周期弹卡、1..66 序号编排及与 AI 弹幕/视觉识款讲解插队协作</span>
        </div>

        <div className="subbox">
          <div className="row wrap" style={{ gap: 14, alignItems: 'center' }}>
            <strong style={{ fontSize: 12.5 }}>单商品讲解模式：</strong>
            <label className="la-checkbox-row">
              <input
                type="radio"
                name="explain-single-mode"
                checked={config.explainCarousel.singleMode === 'periodic'}
                onChange={() =>
                  updateConfig((prev) => ({
                    ...prev,
                    explainCarousel: { ...prev.explainCarousel, singleMode: 'periodic' },
                  }))
                }
              />
              <span>周期弹卡（每 X 秒弹一次，每次持续 Y 秒）</span>
            </label>
            <label className="la-checkbox-row">
              <input
                type="radio"
                name="explain-single-mode"
                checked={config.explainCarousel.singleMode === 'continuous'}
                onChange={() =>
                  updateConfig((prev) => ({
                    ...prev,
                    explainCarousel: { ...prev.explainCarousel, singleMode: 'continuous' },
                  }))
                }
              />
              <span>一直讲（持续保持讲解状态，意外掉落自动补点）</span>
            </label>
          </div>

          <div className="la-form-grid-4" style={{ marginTop: 10 }}>
            <label className="la-field">
              <span>取消讲解后等待 X（3~300 秒）</span>
              <NumericField
                value={config.explainCarousel.intervalSec}
                min={3}
                max={300}
                ariaLabel="讲解周期等待秒数"
                onChangeValue={(intervalSec) =>
                  updateConfig((prev) => ({
                    ...prev,
                    explainCarousel: { ...prev.explainCarousel, intervalSec },
                  }))
                }
              />
            </label>
            <label className="la-field">
              <span>单次讲解持续 Y（3~300 秒）</span>
              <NumericField
                value={config.explainCarousel.durationSec}
                min={3}
                max={300}
                ariaLabel="讲解持续秒数"
                onChangeValue={(durationSec) =>
                  updateConfig((prev) => ({
                    ...prev,
                    explainCarousel: { ...prev.explainCarousel, durationSec },
                  }))
                }
              />
            </label>
            <label className="la-field">
              <span>多商品轮播顺序</span>
              <select
                className="select"
                value={config.explainCarousel.order}
                onChange={(e) =>
                  updateConfig((prev) => ({
                    ...prev,
                    explainCarousel: {
                      ...prev.explainCarousel,
                      order: e.target.value === 'random' ? 'random' : 'sequential',
                    },
                  }))
                }
              >
                <option value="sequential">按编排顺序轮播</option>
                <option value="random">随机轮播</option>
              </select>
            </label>
            <label className="la-field">
              <span>轮播选品方式</span>
              <select
                className="select"
                value={config.explainCarousel.selectionMode}
                onChange={(e) =>
                  updateConfig((prev) => ({
                    ...prev,
                    explainCarousel: {
                      ...prev.explainCarousel,
                      selectionMode: e.target.value === 'by_product' ? 'by_product' : 'by_index',
                    },
                  }))
                }
              >
                <option value="by_index">按商品序号（1..66 快捷编排）</option>
                <option value="by_product">按指定商品 ID</option>
              </select>
            </label>
          </div>

          {config.explainCarousel.singleMode === 'periodic' && (
            <div className="muted" style={{ marginTop: 8, fontSize: 12 }}>
              实测节奏预览：点击「讲解」→ 持续 {config.explainCarousel.durationSec} 秒 → 点击「取消讲解」→ 等待{' '}
              {config.explainCarousel.intervalSec} 秒 → 切换下一拍
            </div>
          )}

          <div className="la-switches-grid" style={{ marginTop: 12 }}>
            <label className="la-checkbox-row">
              <input
                type="checkbox"
                checked={config.explainCarousel.multiEnabled}
                onChange={(e) =>
                  updateConfig((prev) => ({
                    ...prev,
                    explainCarousel: { ...prev.explainCarousel, multiEnabled: e.target.checked },
                  }))
                }
              />
              <span>默认开启多商品自动轮播</span>
            </label>
            <label className="la-checkbox-row">
              <input
                type="checkbox"
                checked={config.explainCarousel.loopRestart}
                onChange={(e) =>
                  updateConfig((prev) => ({
                    ...prev,
                    explainCarousel: { ...prev.explainCarousel, loopRestart: e.target.checked },
                  }))
                }
              />
              <span>一轮播完后自动重新轮播</span>
            </label>
            <label className="la-checkbox-row">
              <input
                type="checkbox"
                checked={config.explainCarousel.autoPromptBoard}
                onChange={(e) =>
                  updateConfig((prev) => ({
                    ...prev,
                    explainCarousel: {
                      ...prev.explainCarousel,
                      autoPromptBoard: e.target.checked,
                    },
                  }))
                }
              />
              <span>自动提词（发送至主播看板）</span>
            </label>
            <label className="la-checkbox-row">
              <input
                type="checkbox"
                checked={config.explainCarousel.autoSendSellingPoint}
                onChange={(e) =>
                  updateConfig((prev) => ({
                    ...prev,
                    explainCarousel: {
                      ...prev.explainCarousel,
                      autoSendSellingPoint: e.target.checked,
                    },
                  }))
                }
              />
              <span>自动发送卖点评论（防刷屏 60s 节流）</span>
            </label>
            <label className="la-checkbox-row">
              <input
                type="checkbox"
                checked={config.explainCarousel.autoPinSellingPoint}
                onChange={(e) =>
                  updateConfig((prev) => ({
                    ...prev,
                    explainCarousel: {
                      ...prev.explainCarousel,
                      autoPinSellingPoint: e.target.checked,
                    },
                  }))
                }
              />
              <span>自动置顶卖点评论</span>
            </label>
            <label className="la-checkbox-row">
              <input
                type="checkbox"
                checked={config.explainCarousel.interleaveWithAiExplain}
                onChange={(e) =>
                  updateConfig((prev) => ({
                    ...prev,
                    explainCarousel: {
                      ...prev.explainCarousel,
                      interleaveWithAiExplain: e.target.checked,
                    },
                  }))
                }
              />
              <span>AI 弹幕/视觉识款求讲自动插队（讲完自动恢复轮播）</span>
            </label>
            <label className="la-checkbox-row">
              <input
                type="checkbox"
                checked={config.explainCarousel.persistent}
                onChange={(e) =>
                  updateConfig((prev) => ({
                    ...prev,
                    explainCarousel: { ...prev.explainCarousel, persistent: e.target.checked },
                  }))
                }
              />
              <span>跨场次常驻</span>
            </label>
          </div>
        </div>

        {config.explainCarousel.selectionMode === 'by_index' ? (
          <div className="subbox">
            <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
              <div className="row wrap" style={{ gap: 8 }}>
                <strong>1..66 轮播序号快捷点选器</strong>
                <span className="muted">按点击先后顺序轮播，再次点击可取消</span>
              </div>
              <div className="row wrap" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    updateConfig((prev) => ({
                      ...prev,
                      explainCarousel: { ...prev.explainCarousel, selectedIndices: [1, 2, 3, 4, 5] },
                    }))
                  }
                >
                  快选 1~5 号
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    updateConfig((prev) => ({
                      ...prev,
                      explainCarousel: {
                        ...prev.explainCarousel,
                        selectedIndices: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
                      },
                    }))
                  }
                >
                  快选 1~10 号
                </button>
                <button
                  type="button"
                  className="btn danger"
                  disabled={config.explainCarousel.selectedIndices.length === 0}
                  onClick={() =>
                    updateConfig((prev) => ({
                      ...prev,
                      explainCarousel: { ...prev.explainCarousel, selectedIndices: [] },
                    }))
                  }
                >
                  清空已选
                </button>
              </div>
            </div>

            <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
              <input
                className="input"
                style={{ maxWidth: 280 }}
                placeholder="批量输入序号如：1, 2, 4, 5"
                value={manualIndicesDraft}
                onChange={(e) => setManualIndicesDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleApplyManualIndices();
                  }
                }}
              />
              <button type="button" className="btn" onClick={handleApplyManualIndices}>
                按输入覆盖编排
              </button>
              <span className="muted" style={{ fontSize: 12 }}>
                当前顺序：
                {config.explainCarousel.selectedIndices.length > 0
                  ? config.explainCarousel.selectedIndices.map((n) => `${n}号`).join(' → ')
                  : '尚未选择（请点选下方序号）'}
              </span>
            </div>

            <div className="la-index-grid" style={{ marginTop: 10 }}>
              {INDEX_GRID_NUMBERS.map((num) => {
                const orderIdx = config.explainCarousel.selectedIndices.indexOf(num);
                const selected = orderIdx !== -1;
                return (
                  <button
                    key={num}
                    type="button"
                    className={`la-index-cell ${selected ? 'active' : ''}`}
                    onClick={() => handleToggleCarouselIndex(num)}
                    title={selected ? `第 ${orderIdx + 1} 顺位：${num}号链接（点击取消）` : `点击加入 ${num}号链接`}
                  >
                    <span>{num}</span>
                    {selected && <i className="la-index-order">{orderIdx + 1}</i>}
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="subbox">
            <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
              <strong>指定商品 ID 轮播（已选 {config.explainCarousel.selectedProductIds.length} 款）</strong>
              <div className="row" style={{ gap: 6 }}>
                <input
                  className="input"
                  style={{ width: 220 }}
                  placeholder="手动添加抖音商品 ID"
                  value={manualProductIdDraft}
                  onChange={(e) => setManualProductIdDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddManualProductId();
                    }
                  }}
                />
                <button type="button" className="btn" onClick={handleAddManualProductId}>
                  添加 ID
                </button>
              </div>
            </div>
            {config.explainCarousel.selectedProductIds.length > 0 && (
              <div className="chip-row" style={{ marginTop: 8 }}>
                {config.explainCarousel.selectedProductIds.map((pid, idx) => (
                  <button
                    key={pid}
                    type="button"
                    className="chip active"
                    onClick={() => handleToggleCarouselProductId(pid)}
                    title="点击移出轮播"
                  >
                    {idx + 1}. {pid} ×
                  </button>
                ))}
              </div>
            )}
            <div className="la-product-pick-grid" style={{ marginTop: 10 }}>
              {state.products.length === 0 ? (
                <span className="muted">当前店铺商品参数库暂无商品，可上方手动输入抖音商品 ID。</span>
              ) : (
                state.products.map((prod) => {
                  const douyinId = (prod.douyinProductId || '').trim();
                  const hasDouyinId = Boolean(douyinId);
                  const selected =
                    hasDouyinId && config.explainCarousel.selectedProductIds.includes(douyinId);
                  return (
                    <button
                      key={prod.id}
                      type="button"
                      disabled={!hasDouyinId}
                      className={`la-product-pick-btn ${selected ? 'active' : ''}`}
                      title={
                        hasDouyinId
                          ? `抖音商品 ID：${douyinId}（点击加入/移出轮播）`
                          : '未同步抖店商品ID，请先在中控台同步或上方手动填写ID'
                      }
                      onClick={() => {
                        if (!hasDouyinId) return;
                        handleToggleCarouselProductId(douyinId);
                      }}
                    >
                      <strong>{prod.linkNo}</strong>
                      <span>{prod.name || '未命名商品'}</span>
                      <span className="muted" style={{ fontSize: 11 }}>
                        {hasDouyinId
                          ? `抖店 ID: ${douyinId}`
                          : '未同步抖店商品ID，请先在中控台同步或上方手动填写ID'}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>

      {/* Section 3: 数据大屏指标预设 & 千川 aavid & 自动发福袋默认规则 */}
      <div className="grid-2">
        {/* Data Panel & Qianchuan aavid */}
        <div className="card">
          <div className="row" style={{ gap: 8 }}>
            <BarChart3 size={16} className="tone-blue" />
            <strong>三、实时数据大屏预设与千川 aavid</strong>
          </div>

          <div className="subbox">
            <div className="la-field">
              <span>店铺千川账户 ID（aavid）</span>
              <div className="row" style={{ gap: 6 }}>
                <input
                  className="input"
                  placeholder="例如：1737597317264398（留空则依赖千川页被动同步）"
                  value={config.dataPanel.qianchuanAavid || ''}
                  onChange={(e) =>
                    updateConfig((prev) => ({
                      ...prev,
                      dataPanel: { ...prev.dataPanel, qianchuanAavid: e.target.value },
                    }))
                  }
                />
                {config.dataPanel.qianchuanAavid && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() =>
                      updateConfig((prev) => ({
                        ...prev,
                        dataPanel: { ...prev.dataPanel, qianchuanAavid: '' },
                      }))
                    }
                  >
                    清空
                  </button>
                )}
              </div>
            </div>

            {/* Online operator aavid one-click backfill suggestions */}
            <div className="la-aavid-suggest-box">
              <div className="row" style={{ gap: 6, fontSize: 12 }}>
                <Radio size={13} className="tone-blue" />
                <strong>在线插件自动采集建议（仅点击后填入，不会自动覆盖云端配置）：</strong>
              </div>
              {qianchuanSuggestions.matched.length === 0 &&
              qianchuanSuggestions.others.length === 0 ? (
                <div className="muted" style={{ fontSize: 12 }}>
                  当前暂无在线插件上报千川 aavid；当值班中控打开一次千川直播大屏后，此处将实时出现一键填入按钮。
                </div>
              ) : (
                <div className="row wrap" style={{ gap: 6 }}>
                  {qianchuanSuggestions.matched.map((op) => (
                    <button
                      key={`matched-${op.userId}-${op.detectedQianchuanAavid}`}
                      type="button"
                      className="btn primary"
                      style={{ fontSize: 12 }}
                      onClick={() => handleFillAavidFromOperator(op)}
                      title={`来自当前店铺在线中控「${op.displayName}」${
                        op.detectedQianchuanRoomId
                          ? `（直播间 ${op.detectedQianchuanRoomId}）`
                          : ''
                      }`}
                    >
                      从在线插件填入 ({op.detectedQianchuanAavid}) · {op.displayName}
                    </button>
                  ))}
                  {qianchuanSuggestions.others.map((op) => (
                    <button
                      key={`other-${op.userId}-${op.detectedQianchuanAavid}`}
                      type="button"
                      className="btn"
                      style={{ fontSize: 12 }}
                      onClick={() => handleFillAavidFromOperator(op)}
                      title={`注意：该中控当前位于「${op.storeName}」，请确认属于同一店铺后再填入`}
                    >
                      从在线插件填入 ({op.detectedQianchuanAavid}) · {op.displayName} [{op.storeName}]
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="grid-3" style={{ marginTop: 12 }}>
              <label className="la-field">
                <span>顶部核心主指标</span>
                <select
                  className="select"
                  value={config.dataPanel.primaryMetric}
                  onChange={(e) =>
                    updateConfig((prev) => ({
                      ...prev,
                      dataPanel: {
                        ...prev.dataPanel,
                        primaryMetric: e.target.value as LiveDataMetricKey,
                      },
                    }))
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
              </label>

              <label className="la-field">
                <span>默认底部详情页签</span>
                <select
                  className="select"
                  value={config.dataPanel.defaultDetailTab}
                  onChange={(e) =>
                    updateConfig((prev) => ({
                      ...prev,
                      dataPanel: {
                        ...prev.dataPanel,
                        defaultDetailTab:
                          e.target.value === 'sales' || e.target.value === 'qianchuan'
                            ? e.target.value
                            : 'traffic',
                      },
                    }))
                  }
                >
                  <option value="traffic">流量渠道</option>
                  <option value="sales">销售量</option>
                  <option value="qianchuan">千川投放</option>
                </select>
              </label>

              <label className="la-field">
                <span>刷新间隔（3~120 秒）</span>
                <NumericField
                  value={config.dataPanel.refreshIntervalSec}
                  min={3}
                  max={120}
                  ariaLabel="数据大屏刷新间隔秒数"
                  onChangeValue={(refreshIntervalSec) =>
                    updateConfig((prev) => ({
                      ...prev,
                      dataPanel: { ...prev.dataPanel, refreshIntervalSec },
                    }))
                  }
                />
              </label>
            </div>

            <label className="la-checkbox-row" style={{ marginTop: 10 }}>
              <input
                type="checkbox"
                checked={config.dataPanel.autoRefreshEnabled !== false}
                onChange={(e) =>
                  updateConfig((prev) => ({
                    ...prev,
                    dataPanel: { ...prev.dataPanel, autoRefreshEnabled: e.target.checked },
                  }))
                }
              />
              <span>后台自动刷新（按上方间隔自动触发罗盘与千川数据同步，防止后台标签休眠）</span>
            </label>

            <div style={{ marginTop: 12 }}>
              <div
                className="between"
                style={{ flexWrap: 'wrap', gap: 8, marginBottom: 8 }}
              >
                <div className="row" style={{ gap: 8 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                    副指标自由组合（最多 {MAX_SECONDARY_METRICS} 项）
                  </span>
                  <span className="tag ok">
                    已选 {selectedSecondaryMetrics.length} / {MAX_SECONDARY_METRICS} 项
                  </span>
                </div>
                <div className="row wrap" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className={`chip ${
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
                    className={`chip ${
                      isSameMetricList(
                        selectedSecondaryMetrics,
                        SECONDARY_METRIC_PRESETS.balanced12,
                      )
                        ? 'active'
                        : ''
                    }`}
                    onClick={() => handleApplySecondaryPreset(SECONDARY_METRIC_PRESETS.balanced12)}
                  >
                    精选12项
                  </button>
                  <button
                    type="button"
                    className={`chip ${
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
                    className={`chip ${selectedSecondaryMetrics.length === 0 ? 'active' : ''}`}
                    onClick={() => handleApplySecondaryPreset([])}
                  >
                    清空
                  </button>
                </div>
              </div>

              {selectedSecondaryMetrics.length > 0 ? (
                <div
                  className="chip-row"
                  style={{
                    marginBottom: 10,
                    padding: '8px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--surface-subtle)',
                  }}
                >
                  {selectedSecondaryMetrics.map((key, idx) => {
                    const meta = LIVE_DATA_METRIC_META[key];
                    return (
                      <span
                        key={`selected-${key}`}
                        className="chip active"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          cursor: 'default',
                        }}
                        title={
                          idx < 6
                            ? `第 ${idx + 1} 项：${meta.label}（折叠状态下常驻前 6 项）`
                            : `第 ${idx + 1} 项：${meta.label}`
                        }
                      >
                        <span>
                          {idx + 1}. {meta.shortLabel}
                        </span>
                        {idx > 0 && (
                          <button
                            type="button"
                            onClick={() => handleMoveSecondaryMetricLeft(idx)}
                            title="前移一位"
                            aria-label={`前移 ${meta.label}`}
                            style={{
                              border: 'none',
                              background: 'transparent',
                              color: 'inherit',
                              cursor: 'pointer',
                              padding: '0 2px',
                              fontSize: 12,
                              lineHeight: 1,
                            }}
                          >
                            ‹
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleToggleSecondaryMetric(key)}
                          title="移除"
                          aria-label={`移除 ${meta.label}`}
                          style={{
                            border: 'none',
                            background: 'transparent',
                            color: 'inherit',
                            cursor: 'pointer',
                            padding: '0 2px',
                            fontSize: 12,
                            lineHeight: 1,
                          }}
                        >
                          ×
                        </button>
                      </span>
                    );
                  })}
                </div>
              ) : (
                <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
                  当前未选择副指标，可点击下方分类标签或上方预设快速配置（前 6 项在侧边栏折叠时常驻展示）。
                </div>
              )}

              <div className="col" style={{ gap: 8 }}>
                {LIVE_DATA_METRIC_GROUPS.map((group) => (
                  <div key={group.id} className="col" style={{ gap: 4 }}>
                    <span className="muted" style={{ fontSize: 11.5, fontWeight: 600 }}>
                      {group.label}
                    </span>
                    <div className="chip-row">
                      {group.keys.map((key) => {
                        const meta = LIVE_DATA_METRIC_META[key];
                        const orderIdx = selectedSecondaryMetrics.indexOf(key);
                        const isSelected = orderIdx >= 0;
                        const isMaxReached =
                          !isSelected &&
                          selectedSecondaryMetrics.length >= MAX_SECONDARY_METRICS;
                        return (
                          <button
                            key={key}
                            type="button"
                            disabled={isMaxReached}
                            className={`chip ${isSelected ? 'active' : ''}`}
                            style={
                              isMaxReached
                                ? { opacity: 0.45, cursor: 'not-allowed' }
                                : undefined
                            }
                            title={
                              isMaxReached
                                ? `最多选择 ${MAX_SECONDARY_METRICS} 项副指标`
                                : meta.label
                            }
                            onClick={() => handleToggleSecondaryMetric(key)}
                          >
                            {isSelected ? `${orderIdx + 1}. ` : ''}
                            {meta.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {(() => {
              const currentAlerts: LiveDataAlertConfig = {
                ...DEFAULT_LIVE_DATA_ALERT_CONFIG,
                ...(config.dataPanel.alerts || {}),
              };
              const updateAlerts = (patch: Partial<LiveDataAlertConfig>) => {
                updateConfig((prev) => ({
                  ...prev,
                  dataPanel: {
                    ...prev.dataPanel,
                    alerts: {
                      ...DEFAULT_LIVE_DATA_ALERT_CONFIG,
                      ...(prev.dataPanel.alerts || {}),
                      ...patch,
                    },
                  },
                }));
              };
              return (
                <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
                  <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 8 }}>
                    异常预警阈值预设（填 0 表示关闭该项预警）
                  </div>
                  <div className="row wrap" style={{ gap: 16, marginBottom: 10 }}>
                    <label className="la-checkbox-row">
                      <input
                        type="checkbox"
                        checked={currentAlerts.enabled}
                        onChange={(e) => updateAlerts({ enabled: e.target.checked })}
                      />
                      <span>启用异常预警条</span>
                    </label>
                    <label className="la-checkbox-row">
                      <input
                        type="checkbox"
                        checked={currentAlerts.soundEnabled}
                        onChange={(e) => updateAlerts({ soundEnabled: e.target.checked })}
                      />
                      <span>预警触发时播放提示音</span>
                    </label>
                  </div>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                      gap: 10,
                    }}
                  >
                    <label className="la-field">
                      <span>1h ROI 下限</span>
                      <NumericField
                        value={currentAlerts.minRoi1h}
                        min={0}
                        max={100}
                        decimals={2}
                        step={0.1}
                        ariaLabel="1h ROI 下限预警阈值"
                        onChangeValue={(minRoi1h) => updateAlerts({ minRoi1h })}
                      />
                    </label>
                    <label className="la-field">
                      <span>在线人数下限</span>
                      <NumericField
                        value={currentAlerts.minOnlineUsers}
                        min={0}
                        max={100000}
                        ariaLabel="实时在线人数下限预警阈值"
                        onChangeValue={(minOnlineUsers) => updateAlerts({ minOnlineUsers })}
                      />
                    </label>
                    <label className="la-field">
                      <span>福袋余量下限</span>
                      <NumericField
                        value={currentAlerts.minLuckyBagRemaining}
                        min={0}
                        max={500}
                        ariaLabel="待发福袋余量下限预警阈值"
                        onChangeValue={(minLuckyBagRemaining) =>
                          updateAlerts({ minLuckyBagRemaining })
                        }
                      />
                    </label>
                    <label className="la-field">
                      <span>千川消耗上限（¥）</span>
                      <NumericField
                        value={currentAlerts.maxQcCostYuan}
                        min={0}
                        max={1000000}
                        decimals={2}
                        step={100}
                        ariaLabel="千川消耗上限预警阈值"
                        onChangeValue={(maxQcCostYuan) => updateAlerts({ maxQcCostYuan })}
                      />
                    </label>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>

        {/* Lucky Bag Default Rules */}
        <div className="card">
          <div className="row" style={{ gap: 8 }}>
            <Gift size={16} className="tone-blue" />
            <strong>四、自动发福袋默认规则</strong>
          </div>

          <div className="subbox" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="muted" style={{ fontSize: 12.5, lineHeight: 1.6 }}>
              仅统一下发循环策略与补投间隔；每场直播待开始的具体福袋活动由现场中控在插件侧边栏内实时勾选。遵循抖音平台规则，同时在投福袋上限严格不超过 2 个。
            </div>

            <label className="la-field">
              <span>默认循环发放模式</span>
              <select
                className="select"
                value={config.autoLuckyBag.mode}
                onChange={(e) =>
                  updateConfig((prev) => ({
                    ...prev,
                    autoLuckyBag: {
                      ...prev.autoLuckyBag,
                      mode:
                        e.target.value === 'single_loop' || e.target.value === 'list_loop'
                          ? e.target.value
                          : 'multi_loop',
                    },
                  }))
                }
              >
                <option value="multi_loop">多福袋循环（推荐 · 最多同时 2 个）</option>
                <option value="single_loop">单循环发放（每次 1 个）</option>
                <option value="list_loop">按列表顺序循环（每次 1 个）</option>
              </select>
            </label>

            <div className="grid-2">
              <label className="la-field">
                <span>同时投放上限（1~2 个）</span>
                <select
                  className="select"
                  value={Math.min(2, Math.max(1, config.autoLuckyBag.maxConcurrent))}
                  onChange={(e) =>
                    updateConfig((prev) => ({
                      ...prev,
                      autoLuckyBag: {
                        ...prev.autoLuckyBag,
                        maxConcurrent: e.target.value === '1' ? 1 : 2,
                      },
                    }))
                  }
                >
                  <option value={2}>2 个（抖音单场上限）</option>
                  <option value={1}>1 个（单发保稳）</option>
                </select>
              </label>

              <label className="la-field">
                <span>补投间隔时间（1~120 秒）</span>
                <NumericField
                  value={config.autoLuckyBag.intervalSec}
                  min={1}
                  max={120}
                  ariaLabel="福袋补投间隔秒数"
                  onChangeValue={(intervalSec) =>
                    updateConfig((prev) => ({
                      ...prev,
                      autoLuckyBag: { ...prev.autoLuckyBag, intervalSec },
                    }))
                  }
                />
              </label>
            </div>

            <label className="la-checkbox-row">
              <input
                type="checkbox"
                checked={config.autoLuckyBag.persistent}
                onChange={(e) =>
                  updateConfig((prev) => ({
                    ...prev,
                    autoLuckyBag: { ...prev.autoLuckyBag, persistent: e.target.checked },
                  }))
                }
              />
              <span>跨场次常驻（下一场开播时保留开关意图，仍需本场先勾选福袋模板）</span>
            </label>
          </div>
        </div>
      </div>
    </div>
  );
}

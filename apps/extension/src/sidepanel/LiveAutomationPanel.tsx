import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  findSimilarLuckyBagTemplateDiffs,
  generateId,
  resolveEffectiveCommentGroups,
  type AutoCommentGroup,
  type AutoLuckyBagTemplateConfig,
  type CloudClientStatus,
  type LiveAutoCommand,
  type LiveAutoLogEntry,
  type LiveAutoUiSnapshot,
  type LiveAutomationConfig,
  type LiveAutomationLocalRuntime,
  type LiveConsoleProductItem,
  type LuckyBagTemplateGroup,
} from '@douyin-assistant/shared';

import type { LiveDataPanelDeepPatch } from './LiveDataPanel.js';

export type LiveAutomationDeepPatch =
  | {
      dataPanel?: LiveDataPanelDeepPatch;
      commentGroups?: AutoCommentGroup[];
      autoComment?: Partial<LiveAutomationConfig['autoComment']>;
      explainCarousel?: Partial<LiveAutomationConfig['explainCarousel']>;
      autoLuckyBag?: Partial<LiveAutomationConfig['autoLuckyBag']>;
    }
  | ((current: LiveAutomationConfig) => LiveAutomationConfig);

export interface LiveAutomationPanelProps {
  config: LiveAutomationConfig;
  runtime: LiveAutomationLocalRuntime;
  snap: LiveAutoUiSnapshot | null;
  products: LiveConsoleProductItem[];
  cloudStatus: CloudClientStatus | null;
  onDispatchCmd: (cmd: LiveAutoCommand) => Promise<boolean>;
  onSaveConfigPatch: (patch: LiveAutomationDeepPatch) => Promise<void>;
  onSaveLocalCommentGroups: (groups: AutoCommentGroup[] | null) => Promise<void>;
  onOpenCloudAdminAutomation: () => void;
  onSyncCloudNow?: () => Promise<void>;
}

type AutoSubTabKey = 'comment' | 'explain' | 'luckybag';
type LuckyBagSubTabKey = 'list' | 'copy_logs';
type ModuleStatusCode =
  | 'idle'
  | 'running'
  | 'waiting'
  | 'paused_offline'
  | 'yielded_to_ai'
  | 'error_paused'
  | 'exhausted';

const COMMENT_MAX_CHARS = 50;

function clampInt(raw: string | number, min: number, max: number, fallback: number): number {
  if (typeof raw === 'string' && raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function formatClock(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return '--:--:--';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '--:--:--';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function formatDateTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return '--';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '--';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${mm}-${dd} ${formatClock(ts)}`;
}

function formatCountdown(sec: number | undefined): string {
  if (sec === undefined || !Number.isFinite(sec)) return '--:--';
  const safe = Math.max(0, Math.round(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function resolveStatusMeta(
  status: ModuleStatusCode | undefined,
  running: boolean,
): { label: string; tone: 'running' | 'paused' | 'yielded' | 'error' | 'idle' } {
  if (status === 'error_paused') {
    return { label: '异常熔断', tone: 'error' };
  }
  if (status === 'yielded_to_ai') {
    return { label: '已让位AI', tone: 'yielded' };
  }
  if (status === 'paused_offline') {
    return { label: '离线挂起', tone: 'paused' };
  }
  if (status === 'exhausted') {
    return { label: '已用尽', tone: 'paused' };
  }
  if (running || status === 'running' || status === 'waiting') {
    return { label: '运行中', tone: 'running' };
  }
  return { label: '待机', tone: 'idle' };
}

function getModuleLogTag(mod: LiveAutoLogEntry['module']): string {
  switch (mod) {
    case 'autoComment':
      return '发评';
    case 'explainCarousel':
      return '讲解';
    case 'autoLuckyBag':
      return '福袋';
    default:
      return '系统';
  }
}

function renderHighlightedCondition(text: string, diffIndices?: number[]): React.ReactNode {
  if (!text) return '无';
  if (!diffIndices || diffIndices.length === 0) return text;
  const diffSet = new Set(diffIndices);
  const chars = Array.from(text);
  const nodes: React.ReactNode[] = [];
  let plainBuf = '';

  const flushPlain = (keySuffix: number) => {
    if (!plainBuf) return;
    nodes.push(<React.Fragment key={`p-${keySuffix}`}>{plainBuf}</React.Fragment>);
    plainBuf = '';
  };

  chars.forEach((ch, idx) => {
    if (diffSet.has(idx)) {
      flushPlain(idx);
      nodes.push(
        <mark key={`d-${idx}`} className="zkb-diff-mark">
          {ch}
        </mark>,
      );
    } else {
      plainBuf += ch;
    }
  });
  flushPlain(chars.length);
  return nodes;
}

interface SwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  ariaLabel: string;
}

function ToggleSwitch({ checked, onChange, disabled, ariaLabel }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      className={`zkb-switch ${checked ? 'on' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span className="zkb-switch-thumb" />
    </button>
  );
}

interface NumericFieldProps {
  value: number;
  min: number;
  max: number;
  unit?: string;
  ariaLabel: string;
  compact?: boolean;
  onCommit: (next: number) => void;
}

function NumericField({
  value,
  min,
  max,
  unit,
  ariaLabel,
  compact,
  onCommit,
}: NumericFieldProps) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  const commit = () => {
    const clamped = clampInt(draft, min, max, value);
    setDraft(String(clamped));
    if (clamped !== value) {
      onCommit(clamped);
    }
  };

  return (
    <span className={`zkb-num-wrap ${compact ? 'compact' : ''}`}>
      <input
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        aria-label={ariaLabel}
        className="zkb-num-input zkb-tabular"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            commit();
            (e.currentTarget as HTMLInputElement).blur();
          }
        }}
      />
      {unit && <span className="zkb-num-unit">{unit}</span>}
    </span>
  );
}

export const LiveAutomationPanel = React.memo(function LiveAutomationPanel({
  config,
  runtime,
  snap,
  products,
  cloudStatus,
  onDispatchCmd,
  onSaveConfigPatch,
  onSaveLocalCommentGroups,
  onOpenCloudAdminAutomation,
  onSyncCloudNow,
}: LiveAutomationPanelProps) {
  const [activeSubTab, setActiveSubTab] = useState<AutoSubTabKey>('comment');
  const [logsExpanded, setLogsExpanded] = useState(true);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [syncingCloud, setSyncingCloud] = useState(false);

  // --- Comment Local Editor state ---
  const [localEditorOpen, setLocalEditorOpen] = useState(false);
  const [editorMode, setEditorMode] = useState<'item' | 'bulk'>('item');
  const [draftGroups, setDraftGroups] = useState<AutoCommentGroup[]>([]);
  const [editingGroupId, setEditingGroupId] = useState('');
  const [bulkText, setBulkText] = useState('');
  const [previewExpanded, setPreviewExpanded] = useState(true);

  // --- Explain Carousel state ---
  const [productFilter, setProductFilter] = useState('');
  const [indexGridCap, setIndexGridCap] = useState(20);

  // --- Lucky Bag state ---
  const [luckySubTab, setLuckySubTab] = useState<LuckyBagSubTabKey>('list');
  const [refreshingBags, setRefreshingBags] = useState(false);
  const [copyModalOpen, setCopyModalOpen] = useState(false);
  const [copyTargetKey, setCopyTargetKey] = useState('');
  const [copyCountDraft, setCopyCountDraft] = useState('5');
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [optimisticSelectedBagKeys, setOptimisticSelectedBagKeys] = useState<string[] | null>(null);
  const bagSelectionReqSeqRef = useRef(0);
  const autoRefreshedBagsRef = useRef(false);

  // Auto-fetch lucky bag list once on first visit to luckybag sub-tab if never polled yet
  useEffect(() => {
    if (activeSubTab !== 'luckybag') return;
    if (!snap || autoRefreshedBagsRef.current) return;
    if (snap.autoLuckyBag.lastPollAt || snap.autoLuckyBag.templateGroups.length > 0) {
      autoRefreshedBagsRef.current = true;
      return;
    }
    autoRefreshedBagsRef.current = true;
    void handleRefreshLuckyBags();
  }, [activeSubTab, snap]);

  // Tick every 1s only when countdowns are active
  const hasLiveCountdown = Boolean(
    snap?.autoComment.nextActionAt ||
      snap?.explainCarousel.nextActionAt ||
      snap?.autoLuckyBag.nextActionAt ||
      (snap?.autoLuckyBag.runningActivities?.length ?? 0) > 0,
  );

  useEffect(() => {
    if (!hasLiveCountdown) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasLiveCountdown]);

  // Derived module running & status states
  const commentRunning = snap?.autoComment.running ?? runtime.running.autoComment;
  const explainRunning = snap?.explainCarousel.running ?? runtime.running.explainCarousel;
  const luckyRunning = snap?.autoLuckyBag.running ?? runtime.running.autoLuckyBag;

  const commentStatus = resolveStatusMeta(snap?.autoComment.status, commentRunning);
  const explainStatus = resolveStatusMeta(snap?.explainCarousel.status, explainRunning);
  const luckyStatus = resolveStatusMeta(snap?.autoLuckyBag.status, luckyRunning);

  // --- Comment groups resolution (exact parity with AutoCommentController) ---
  const { groups: effectiveGroups, isLocalOverride } = useMemo(
    () => resolveEffectiveCommentGroups(config, runtime),
    [config, runtime],
  );

  const activeCommentGroup = useMemo(() => {
    return (
      effectiveGroups.find((g) => g.id === config.autoComment.activeGroupId) ||
      effectiveGroups[0] ||
      null
    );
  }, [effectiveGroups, config.autoComment.activeGroupId]);

  const activeGroupItems = activeCommentGroup?.items ?? [];
  const overLimitCount = useMemo(
    () => activeGroupItems.filter((line) => line.trim().length > COMMENT_MAX_CHARS).length,
    [activeGroupItems],
  );

  const pinIndexCandidates = useMemo(() => {
    const maxPin = config.autoComment.autoPinIndices.reduce((m, n) => Math.max(m, n), 0);
    const total = Math.max(activeGroupItems.length, maxPin);
    return Array.from({ length: total }, (_, idx) => idx + 1);
  }, [activeGroupItems.length, config.autoComment.autoPinIndices]);

  // --- Local Comment Editor helpers ---
  const openLocalEditor = () => {
    const cloned = effectiveGroups.map((g) => ({
      ...g,
      items: [...g.items],
    }));
    const seeded =
      cloned.length > 0
        ? cloned
        : [
            {
              id: generateId('cg'),
              name: '本机临时发评组',
              items: [''],
              updatedAt: Date.now(),
            },
          ];
    const initialId =
      activeCommentGroup && seeded.some((g) => g.id === activeCommentGroup.id)
        ? activeCommentGroup.id
        : seeded[0].id;
    const initialGroup = seeded.find((g) => g.id === initialId) || seeded[0];
    setDraftGroups(seeded);
    setEditingGroupId(initialId);
    setBulkText(initialGroup.items.join('\n'));
    setEditorMode('item');
    setLocalEditorOpen(true);
  };

  const editingGroup = useMemo(
    () => draftGroups.find((g) => g.id === editingGroupId) || draftGroups[0] || null,
    [draftGroups, editingGroupId],
  );

  const syncBulkFromGroup = (group: AutoCommentGroup | null) => {
    setBulkText(group ? group.items.join('\n') : '');
  };

  const commitBulkIntoDraft = (groups: AutoCommentGroup[], groupId: string, rawText: string) => {
    const lines = rawText.split(/\r?\n/);
    return groups.map((g) =>
      g.id === groupId ? { ...g, items: lines, updatedAt: Date.now() } : g,
    );
  };

  const handleSwitchEditingGroup = (nextId: string) => {
    const synced =
      editorMode === 'bulk' && editingGroup
        ? commitBulkIntoDraft(draftGroups, editingGroup.id, bulkText)
        : draftGroups;
    setDraftGroups(synced);
    setEditingGroupId(nextId);
    const target = synced.find((g) => g.id === nextId) || null;
    syncBulkFromGroup(target);
  };

  const handleSwitchEditorMode = (nextMode: 'item' | 'bulk') => {
    if (nextMode === editorMode) return;
    if (nextMode === 'bulk') {
      syncBulkFromGroup(editingGroup);
      setEditorMode('bulk');
    } else {
      if (editingGroup) {
        const synced = commitBulkIntoDraft(draftGroups, editingGroup.id, bulkText);
        setDraftGroups(synced);
      }
      setEditorMode('item');
    }
  };

  const handleAddDraftGroup = () => {
    const base =
      editorMode === 'bulk' && editingGroup
        ? commitBulkIntoDraft(draftGroups, editingGroup.id, bulkText)
        : draftGroups;
    const newGroup: AutoCommentGroup = {
      id: generateId('cg'),
      name: `本机分组 ${base.length + 1}`,
      items: [''],
      updatedAt: Date.now(),
    };
    const next = [...base, newGroup];
    setDraftGroups(next);
    setEditingGroupId(newGroup.id);
    setBulkText('');
  };

  const handleDeleteDraftGroup = (groupId: string) => {
    const base =
      editorMode === 'bulk' && editingGroup
        ? commitBulkIntoDraft(draftGroups, editingGroup.id, bulkText)
        : draftGroups;
    const next = base.filter((g) => g.id !== groupId);
    setDraftGroups(next);
    const fallback = next[0] || null;
    setEditingGroupId(fallback?.id || '');
    syncBulkFromGroup(fallback);
  };

  const handleRenameDraftGroup = (groupId: string, name: string) => {
    setDraftGroups((prev) =>
      prev.map((g) => (g.id === groupId ? { ...g, name, updatedAt: Date.now() } : g)),
    );
  };

  const handleUpdateDraftItem = (groupId: string, idx: number, value: string) => {
    setDraftGroups((prev) =>
      prev.map((g) => {
        if (g.id !== groupId) return g;
        const nextItems = [...g.items];
        nextItems[idx] = value;
        return { ...g, items: nextItems, updatedAt: Date.now() };
      }),
    );
  };

  const handleAddDraftItem = (groupId: string) => {
    setDraftGroups((prev) =>
      prev.map((g) =>
        g.id === groupId ? { ...g, items: [...g.items, ''], updatedAt: Date.now() } : g,
      ),
    );
  };

  const handleRemoveDraftItem = (groupId: string, idx: number) => {
    setDraftGroups((prev) =>
      prev.map((g) => {
        if (g.id !== groupId) return g;
        const nextItems = g.items.filter((_, i) => i !== idx);
        return { ...g, items: nextItems, updatedAt: Date.now() };
      }),
    );
  };

  const applySelectedGroupActivation = async (
    targetId: string,
    sourceGroups: AutoCommentGroup[],
  ) => {
    const existsInCloud = config.commentGroups.some((g) => g.id === targetId);
    if (existsInCloud) {
      await onSaveConfigPatch({
        autoComment: {
          activeGroupId: targetId,
        },
      });
      return;
    }

    // Target is a local-only group: normalizeLiveAutomationConfig drops unknown activeGroupId
    // against cloud commentGroups, while AutoCommentController falls back to groups[0] when no
    // group matches config.autoComment.activeGroupId. Put targetId first and detach any colliding
    // cloud id in the local copy so controller and UI always agree on the active group.
    const target = sourceGroups.find((g) => g.id === targetId);
    if (!target) return;
    const cloudActiveId = config.autoComment.activeGroupId;
    const reordered = [target, ...sourceGroups.filter((g) => g.id !== targetId)].map((g, idx) => {
      if (idx > 0 && cloudActiveId && g.id === cloudActiveId) {
        return { ...g, id: `local_${g.id}_${idx}` };
      }
      return g;
    });
    await onSaveLocalCommentGroups(reordered);
  };

  const handleSaveLocalEditor = async () => {
    const latest =
      editorMode === 'bulk' && editingGroup
        ? commitBulkIntoDraft(draftGroups, editingGroup.id, bulkText)
        : draftGroups;

    const cleaned: AutoCommentGroup[] = latest.map((g, idx) => ({
      id: g.id || generateId('cg'),
      name: g.name.trim() || `未命名分组 ${idx + 1}`,
      items: g.items.map((line) => line.trim()).filter(Boolean),
      updatedAt: Date.now(),
    }));

    const selectedId = editingGroup?.id;
    const selectedIsLocalOnly =
      Boolean(selectedId) && !config.commentGroups.some((g) => g.id === selectedId);

    if (selectedId && selectedIsLocalOnly) {
      const target = cleaned.find((g) => g.id === selectedId);
      const cloudActiveId = config.autoComment.activeGroupId;
      const ordered = target
        ? [target, ...cleaned.filter((g) => g.id !== selectedId)].map((g, idx) =>
            idx > 0 && cloudActiveId && g.id === cloudActiveId
              ? { ...g, id: `local_${g.id}_${idx}` }
              : g,
          )
        : cleaned;
      await onSaveLocalCommentGroups(ordered);
    } else {
      await onSaveLocalCommentGroups(cleaned);
      if (selectedId && selectedId !== config.autoComment.activeGroupId) {
        await onSaveConfigPatch({
          autoComment: {
            activeGroupId: selectedId,
          },
        });
      }
    }
    setLocalEditorOpen(false);
  };

  const handleOpenCloudOrLocalGroups = () => {
    const hasCloudAdmin = Boolean(cloudStatus?.loggedIn);
    if (!hasCloudAdmin) {
      if (!localEditorOpen) openLocalEditor();
    }
    onOpenCloudAdminAutomation();
  };

  const handleSyncCloudNow = async () => {
    if (!onSyncCloudNow || syncingCloud) return;
    setSyncingCloud(true);
    try {
      await onSyncCloudNow();
    } finally {
      setSyncingCloud(false);
    }
  };

  const handleToggleAutoPinIndex = (idx1Based: number) => {
    void onSaveConfigPatch((current) => {
      const exists = current.autoComment.autoPinIndices.includes(idx1Based);
      const next = exists
        ? current.autoComment.autoPinIndices.filter((n) => n !== idx1Based)
        : [...current.autoComment.autoPinIndices, idx1Based].sort((a, b) => a - b);
      return {
        ...current,
        autoComment: {
          ...current.autoComment,
          autoPinIndices: next,
        },
      };
    });
  };

  // --- Explain Carousel helpers ---
  const productsByIndex = useMemo(() => {
    const map = new Map<number, LiveConsoleProductItem>();
    for (const p of products) {
      if (p.linkIndex > 0 && !map.has(p.linkIndex)) {
        map.set(p.linkIndex, p);
      }
    }
    return map;
  }, [products]);

  const productsById = useMemo(() => {
    const map = new Map<string, LiveConsoleProductItem>();
    for (const p of products) {
      if (p.productId && !map.has(p.productId)) {
        map.set(p.productId, p);
      }
    }
    return map;
  }, [products]);

  const maxProductIndex = useMemo(
    () => products.reduce((m, p) => Math.max(m, p.linkIndex || 0), 0),
    [products],
  );
  const maxSelectedIndex = useMemo(
    () => config.explainCarousel.selectedIndices.reduce((m, n) => Math.max(m, n), 0),
    [config.explainCarousel.selectedIndices],
  );
  const effectiveIndexGridMax = Math.max(maxProductIndex, maxSelectedIndex, indexGridCap, 12);

  const filteredProductsForCarousel = useMemo(() => {
    const q = productFilter.trim().toLowerCase();
    if (!q) return products;
    return products.filter(
      (p) =>
        p.title.toLowerCase().includes(q) ||
        p.linkNo.toLowerCase().includes(q) ||
        String(p.linkIndex).includes(q) ||
        p.productId.toLowerCase().includes(q),
    );
  }, [products, productFilter]);

  const selectedSingleExplainValue = useMemo(() => {
    if (runtime.sessionOverrides.singleExplainProductId) {
      return `pid:${runtime.sessionOverrides.singleExplainProductId}`;
    }
    if (runtime.sessionOverrides.singleExplainLinkIndex) {
      return `idx:${runtime.sessionOverrides.singleExplainLinkIndex}`;
    }
    return '';
  }, [
    runtime.sessionOverrides.singleExplainProductId,
    runtime.sessionOverrides.singleExplainLinkIndex,
  ]);

  const selectedSingleExplainOptionMissing = useMemo(() => {
    if (!selectedSingleExplainValue) return false;
    return !products.some((p) => {
      const val = p.productId ? `pid:${p.productId}` : `idx:${p.linkIndex}`;
      return val === selectedSingleExplainValue;
    });
  }, [products, selectedSingleExplainValue]);

  const handleChangeSingleExplainTarget = (raw: string) => {
    if (!raw) {
      // Send empty string / 0 (instead of undefined) so JSON messaging clears persisted fields
      void onDispatchCmd({
        type: 'update_session_overrides',
        patch: {
          singleExplainProductId: '',
          singleExplainLinkIndex: 0,
        },
      });
      return;
    }
    if (raw.startsWith('pid:')) {
      const pid = raw.slice(4);
      const matched = productsById.get(pid);
      void onDispatchCmd({
        type: 'update_session_overrides',
        patch: {
          singleExplainProductId: pid,
          singleExplainLinkIndex: matched?.linkIndex ?? 0,
        },
      });
      return;
    }
    if (raw.startsWith('idx:')) {
      const idx = Number(raw.slice(4));
      const matched = productsByIndex.get(idx);
      void onDispatchCmd({
        type: 'update_session_overrides',
        patch: {
          singleExplainProductId: matched?.productId ?? '',
          singleExplainLinkIndex: idx,
        },
      });
    }
  };

  const handleToggleCarouselIndex = (idx: number) => {
    void onSaveConfigPatch((current) => {
      const prev = current.explainCarousel.selectedIndices;
      const next = prev.includes(idx) ? prev.filter((n) => n !== idx) : [...prev, idx];
      return {
        ...current,
        explainCarousel: {
          ...current.explainCarousel,
          selectedIndices: next,
        },
      };
    });
  };

  const handleToggleCarouselProduct = (productId: string) => {
    if (!productId) return;
    void onSaveConfigPatch((current) => {
      const prev = current.explainCarousel.selectedProductIds;
      const next = prev.includes(productId)
        ? prev.filter((id) => id !== productId)
        : [...prev, productId];
      return {
        ...current,
        explainCarousel: {
          ...current.explainCarousel,
          selectedProductIds: next,
        },
      };
    });
  };

  const handleSelectAllCarouselTargets = () => {
    if (config.explainCarousel.selectionMode === 'by_index') {
      const allIndices =
        products.length > 0
          ? Array.from(new Set(products.map((p) => p.linkIndex).filter((n) => n >= 1))).sort(
              (a, b) => a - b,
            )
          : Array.from({ length: effectiveIndexGridMax }, (_, i) => i + 1);
      void onSaveConfigPatch({
        explainCarousel: {
          selectedIndices: allIndices,
        },
      });
    } else {
      const allIds = Array.from(
        new Set(products.map((p) => p.productId).filter((id) => Boolean(id && id.trim()))),
      );
      void onSaveConfigPatch({
        explainCarousel: {
          selectedProductIds: allIds,
        },
      });
    }
  };

  const handleClearCarouselTargets = () => {
    if (config.explainCarousel.selectionMode === 'by_index') {
      void onSaveConfigPatch({
        explainCarousel: {
          selectedIndices: [],
        },
      });
    } else {
      void onSaveConfigPatch({
        explainCarousel: {
          selectedProductIds: [],
        },
      });
    }
  };

  // --- Lucky Bag helpers ---
  const templateGroups = snap?.autoLuckyBag.templateGroups ?? [];
  const templateDiffs = useMemo(
    () => findSimilarLuckyBagTemplateDiffs(templateGroups),
    [templateGroups],
  );
  const runningActivities = snap?.autoLuckyBag.runningActivities ?? [];
  const copyLogs = snap?.autoLuckyBag.copyLogs ?? runtime.luckyBagCopyLogs ?? [];
  const inFlightBagIds = useMemo(
    () => new Set(snap?.autoLuckyBag.inFlightActivityIds ?? []),
    [snap?.autoLuckyBag.inFlightActivityIds],
  );
  const effectiveActiveBagCount = useMemo(() => {
    const ids = new Set<string>();
    for (const act of runningActivities) {
      if (act.activityId) ids.add(act.activityId);
    }
    for (const id of inFlightBagIds) {
      if (id) ids.add(id);
    }
    return ids.size;
  }, [runningActivities, inFlightBagIds]);
  const bagSnapshotBaseTs = snap?.autoLuckyBag.lastPollAt || snap?.updatedAt || nowMs;
  const bagElapsedSec = Math.max(0, Math.floor((nowMs - bagSnapshotBaseTs) / 1000));

  const persistedSelectedBagKeys =
    snap?.autoLuckyBag.selectedTemplateKeys ??
    runtime.sessionOverrides.selectedLuckyBagTemplateKeys ??
    [];
  const persistedSelectedBagKeysSig = useMemo(
    () => JSON.stringify(persistedSelectedBagKeys),
    [persistedSelectedBagKeys],
  );
  const prevPersistedSelectedBagKeysSigRef = useRef(persistedSelectedBagKeysSig);
  const selectedBagKeys = optimisticSelectedBagKeys ?? persistedSelectedBagKeys;

  useEffect(() => {
    if (prevPersistedSelectedBagKeysSigRef.current !== persistedSelectedBagKeysSig) {
      prevPersistedSelectedBagKeysSigRef.current = persistedSelectedBagKeysSig;
      setOptimisticSelectedBagKeys(null);
      return;
    }
    setOptimisticSelectedBagKeys((prev) =>
      prev !== null && JSON.stringify(prev) === persistedSelectedBagKeysSig ? null : prev,
    );
  }, [persistedSelectedBagKeysSig, optimisticSelectedBagKeys]);

  useEffect(() => {
    if (!copyModalOpen && !deleteModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setCopyModalOpen(false);
        setDeleteModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [copyModalOpen, deleteModalOpen]);

  const selectedBagSet = useMemo(() => new Set(selectedBagKeys), [selectedBagKeys]);

  const selectedTemplateGroups = useMemo(
    () => templateGroups.filter((g) => selectedBagSet.has(g.templateKey)),
    [templateGroups, selectedBagSet],
  );

  const selectedPendingActivityIds = useMemo(() => {
    const ids: string[] = [];
    for (const g of selectedTemplateGroups) {
      for (const id of g.pendingActivityIds) {
        ids.push(id);
      }
    }
    return Array.from(new Set(ids));
  }, [selectedTemplateGroups]);

  const updateSelectedBagKeys = async (nextKeys: string[]) => {
    const seq = ++bagSelectionReqSeqRef.current;
    setOptimisticSelectedBagKeys(nextKeys);
    let ok = false;
    try {
      ok = Boolean(
        await onDispatchCmd({
          type: 'update_session_overrides',
          patch: { selectedLuckyBagTemplateKeys: nextKeys },
        }),
      );
    } catch {
      ok = false;
    }
    if (!ok && seq === bagSelectionReqSeqRef.current) {
      setOptimisticSelectedBagKeys(null);
    }
  };

  const handleToggleBagTemplate = (templateKey: string) => {
    const validKeys = new Set(templateGroups.map((g) => g.templateKey));
    const baseKeys =
      validKeys.size > 0
        ? selectedBagKeys.filter((k) => validKeys.has(k))
        : selectedBagKeys;
    const exists = baseKeys.includes(templateKey);
    const next = exists
      ? baseKeys.filter((k) => k !== templateKey)
      : [...baseKeys, templateKey];
    void updateSelectedBagKeys(next);
  };

  const handleRefreshLuckyBags = async () => {
    setRefreshingBags(true);
    try {
      await onDispatchCmd({ type: 'refresh_lucky_bags' });
    } finally {
      setRefreshingBags(false);
    }
  };

  const openCopyModal = (preferredGroup?: LuckyBagTemplateGroup) => {
    const defaultTarget =
      preferredGroup ||
      selectedTemplateGroups.find((g) => g.sampleActivityId) ||
      templateGroups.find((g) => g.sampleActivityId) ||
      null;
    setCopyTargetKey(defaultTarget?.templateKey || '');
    setCopyCountDraft('5');
    setCopyModalOpen(true);
  };

  const copyTargetGroup = useMemo(
    () =>
      templateGroups.find((g) => g.templateKey === copyTargetKey) ||
      templateGroups.find((g) => g.sampleActivityId) ||
      null,
    [templateGroups, copyTargetKey],
  );

  const handleConfirmBatchCopy = async () => {
    if (!copyTargetGroup) return;
    const activityId =
      copyTargetGroup.pendingActivityIds[0] || copyTargetGroup.sampleActivityId || '';
    if (!activityId) return;
    const count = clampInt(copyCountDraft, 1, 50, 5);
    setCopyModalOpen(false);
    await onDispatchCmd({
      type: 'batch_copy_lucky_bags',
      activityId,
      prizeName: copyTargetGroup.prizeName,
      count,
    });
  };

  const handleConfirmBatchDelete = async () => {
    if (selectedPendingActivityIds.length === 0) {
      setDeleteModalOpen(false);
      return;
    }
    setDeleteModalOpen(false);
    await onDispatchCmd({
      type: 'batch_delete_lucky_bags',
      activityIds: selectedPendingActivityIds,
    });
  };

  // --- Bulk line over-limit stats for local editor ---
  const bulkLineAudit = useMemo(() => {
    const rawLines = bulkText.split(/\r?\n/);
    const nonEmpty: Array<{ lineNo: number; length: number }> = [];
    const overLimit: Array<{ lineNo: number; length: number }> = [];
    rawLines.forEach((raw, idx) => {
      const trimmed = raw.trim();
      if (!trimmed) return;
      const item = { lineNo: idx + 1, length: trimmed.length };
      nonEmpty.push(item);
      if (trimmed.length > COMMENT_MAX_CHARS) {
        overLimit.push(item);
      }
    });
    return { nonEmptyCount: nonEmpty.length, overLimit };
  }, [bulkText]);

  // --- Countdown helpers ---
  const commentNextSec =
    snap?.autoComment.nextActionAt && snap.autoComment.nextActionAt > nowMs
      ? Math.ceil((snap.autoComment.nextActionAt - nowMs) / 1000)
      : null;
  const explainNextSec =
    snap?.explainCarousel.nextActionAt && snap.explainCarousel.nextActionAt > nowMs
      ? Math.ceil((snap.explainCarousel.nextActionAt - nowMs) / 1000)
      : null;
  const luckyNextSec =
    snap?.autoLuckyBag.nextActionAt && snap.autoLuckyBag.nextActionAt > nowMs
      ? Math.ceil((snap.autoLuckyBag.nextActionAt - nowMs) / 1000)
      : null;

  const recentLogs = (snap?.logs ?? []).slice(0, 30);
  const batchCopyProgress = snap?.autoLuckyBag.batchCopyProgress;
  const effectiveMaxLuckyConcurrent =
    config.autoLuckyBag.mode === 'multi_loop' ? Math.min(2, Math.max(1, config.autoLuckyBag.maxConcurrent)) : 1;

  return (
    <div className="zkb-auto-panel">
      {/* 3-Module Sub-Tab Bar */}
      <div className="zkb-auto-subtabs" role="tablist" aria-label="中控自动化模块">
        {(
          [
            { key: 'comment', label: '定时发评', status: commentStatus },
            { key: 'explain', label: '自动讲解', status: explainStatus },
            { key: 'luckybag', label: '自动发福袋', status: luckyStatus },
          ] as Array<{
            key: AutoSubTabKey;
            label: string;
            status: ReturnType<typeof resolveStatusMeta>;
          }>
        ).map((tab) => {
          const active = activeSubTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={active}
              className={`zkb-auto-subtab ${active ? 'active' : ''}`}
              onClick={() => setActiveSubTab(tab.key)}
            >
              <span className={`zkb-status-dot tone-${tab.status.tone}`} aria-hidden="true" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* =================================================================
          SUB-TAB 1: 定时自动发评
         ================================================================= */}
      {activeSubTab === 'comment' && (
        <div className="zkb-auto-section">
          <div className="zkb-card zkb-auto-card">
            <div className="zkb-auto-card-head">
              <div className="zkb-auto-title-group">
                <span className="zkb-card-title">定时自动发评</span>
                <span className={`zkb-status-badge tone-${commentStatus.tone}`}>
                  {commentStatus.label}
                  {commentStatus.tone === 'running' && commentNextSec !== null
                    ? ` · ${commentNextSec}s`
                    : ''}
                </span>
              </div>
              <ToggleSwitch
                checked={commentRunning}
                ariaLabel="自动发评总开关"
                onChange={(next) =>
                  void onDispatchCmd({ type: 'toggle_module', module: 'autoComment', running: next })
                }
              />
            </div>

            {snap?.autoComment.lastError && (
              <div className="zkb-inline-alert tone-error">{snap.autoComment.lastError}</div>
            )}
            {snap?.autoComment.lastDeferredReason && commentRunning && (
              <div className="zkb-inline-alert tone-warn">
                避让中：{snap.autoComment.lastDeferredReason}
              </div>
            )}

            <div className="zkb-stat-strip zkb-tabular">
              <span>
                已发 <strong>{snap?.autoComment.sentCount ?? 0}</strong> 条
              </span>
              <span>
                进度{' '}
                <strong>
                  {snap?.autoComment.totalItems
                    ? `${Math.min(snap.autoComment.currentIndex + 1, snap.autoComment.totalItems)}/${snap.autoComment.totalItems}`
                    : `${activeGroupItems.length}条`}
                </strong>
              </span>
              {snap?.autoComment.lastSentAt && (
                <span>最近 {formatClock(snap.autoComment.lastSentAt)}</span>
              )}
            </div>

            {/* Persistent switch */}
            <div className="zkb-form-row">
              <div className="zkb-form-label-col">
                <span className="zkb-form-label">是否常驻</span>
                <span className="zkb-form-hint">下一场开播自动保持开关状态</span>
              </div>
              <ToggleSwitch
                checked={config.autoComment.persistent}
                ariaLabel="定时发评是否常驻"
                onChange={(next) =>
                  void onSaveConfigPatch({
                    autoComment: { persistent: next },
                  })
                }
              />
            </div>

            {/* Interval & Cycle Interval */}
            <div className="zkb-form-grid-2">
              <div className="zkb-field-box">
                <span className="zkb-form-label">评论间隔</span>
                <NumericField
                  value={config.autoComment.intervalSec}
                  min={5}
                  max={600}
                  unit="秒"
                  ariaLabel="评论间隔秒数"
                  onCommit={(v) =>
                    void onSaveConfigPatch({
                      autoComment: { intervalSec: v },
                    })
                  }
                />
              </div>
              <div className="zkb-field-box">
                <span className="zkb-form-label">循环间隔时长</span>
                <NumericField
                  value={config.autoComment.cycleIntervalSec}
                  min={5}
                  max={1800}
                  unit="秒"
                  ariaLabel="循环间隔时长秒数"
                  onCommit={(v) =>
                    void onSaveConfigPatch({
                      autoComment: { cycleIntervalSec: v },
                    })
                  }
                />
              </div>
            </div>

            {/* Send Order */}
            <div className="zkb-form-row">
              <span className="zkb-form-label">发评顺序</span>
              <div className="zkb-seg-mini">
                <button
                  type="button"
                  className={`zkb-seg-mini-btn ${config.autoComment.order === 'sequential' ? 'active' : ''}`}
                  onClick={() =>
                    void onSaveConfigPatch({
                      autoComment: { order: 'sequential' },
                    })
                  }
                >
                  按序发评
                </button>
                <button
                  type="button"
                  className={`zkb-seg-mini-btn ${config.autoComment.order === 'random' ? 'active' : ''}`}
                  onClick={() =>
                    void onSaveConfigPatch({
                      autoComment: { order: 'random' },
                    })
                  }
                >
                  随机发评
                </button>
              </div>
            </div>

            {/* Comment Group selector + Cloud link + Local override controls */}
            <div className="zkb-form-block">
              <div className="zkb-form-head-inline">
                <div className="zkb-label-with-badge">
                  <span className="zkb-form-label">使用发评组</span>
                  {isLocalOverride && (
                    <span className="zkb-local-override-badge">本机临时微调</span>
                  )}
                </div>
                <div className="zkb-head-actions-inline">
                  {cloudStatus?.loggedIn && onSyncCloudNow && (
                    <button
                      type="button"
                      className="zkb-btn xs zkb-sync-cloud-btn"
                      disabled={syncingCloud}
                      onClick={() => void handleSyncCloudNow()}
                      title="立即从云端同步最新定时发评话术组与配置"
                    >
                      {syncingCloud ? '同步中...' : '同步云端'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="zkb-link-btn"
                    onClick={handleOpenCloudOrLocalGroups}
                    title={
                      cloudStatus?.loggedIn
                        ? '在云端后台管理全店发评话术组'
                        : '当前未登录云端，点击打开本机临时编辑'
                    }
                  >
                    去后台管理发评组 &gt;
                  </button>
                </div>
              </div>

              <select
                className="zkb-select"
                aria-label="选择发评组"
                value={activeCommentGroup?.id || ''}
                onChange={(e) => {
                  const nextId = e.target.value;
                  if (!nextId) return;
                  void applySelectedGroupActivation(nextId, effectiveGroups);
                }}
              >
                {effectiveGroups.length === 0 ? (
                  <option value="">暂无发评组（请点击下方本机临时编辑新建）</option>
                ) : (
                  effectiveGroups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}（{g.items.length}条）
                    </option>
                  ))
                )}
              </select>

              <div className="zkb-btn-row">
                <button
                  type="button"
                  className={`zkb-btn xs ${localEditorOpen ? 'primary' : 'accent'}`}
                  onClick={() => {
                    if (localEditorOpen) setLocalEditorOpen(false);
                    else openLocalEditor();
                  }}
                >
                  {localEditorOpen ? '收起本机编辑' : '本机临时编辑'}
                </button>
                {isLocalOverride && (
                  <button
                    type="button"
                    className="zkb-btn xs warn"
                    onClick={() => {
                      setLocalEditorOpen(false);
                      void onSaveLocalCommentGroups(null);
                    }}
                  >
                    恢复云端默认
                  </button>
                )}
              </div>

              {isLocalOverride && config.commentGroups.length > 0 && (
                <div className="zkb-inline-alert tone-warn zkb-local-override-note">
                  {`当前使用本机临时发评组（云端有 ${config.commentGroups.length} 组）；点「恢复云端默认」可完全切回云端配置`}
                </div>
              )}
            </div>

            {/* Inline Local Group Editor */}
            {localEditorOpen && (
              <div className="zkb-local-editor">
                <div className="zkb-local-editor-head">
                  <span className="zkb-local-editor-title">本机临时发评组编辑</span>
                  <button
                    type="button"
                    className="zkb-btn xs accent"
                    onClick={handleAddDraftGroup}
                  >
                    + 新建组
                  </button>
                </div>

                {draftGroups.length > 0 ? (
                  <>
                    <div className="zkb-editor-group-bar">
                      <select
                        className="zkb-select"
                        aria-label="选择要编辑的本机发评组"
                        value={editingGroup?.id || ''}
                        onChange={(e) => handleSwitchEditingGroup(e.target.value)}
                      >
                        {draftGroups.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name || '未命名分组'}（{g.items.filter((x) => x.trim()).length}条）
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="zkb-btn xs danger"
                        disabled={!editingGroup}
                        onClick={() => editingGroup && handleDeleteDraftGroup(editingGroup.id)}
                      >
                        删除组
                      </button>
                    </div>

                    {editingGroup && (
                      <>
                        <div className="zkb-editor-rename-row">
                          <input
                            type="text"
                            className="zkb-text-input"
                            placeholder="输入分组名称..."
                            value={editingGroup.name}
                            onChange={(e) =>
                              handleRenameDraftGroup(editingGroup.id, e.target.value)
                            }
                          />
                          <div className="zkb-seg-mini">
                            <button
                              type="button"
                              className={`zkb-seg-mini-btn ${editorMode === 'item' ? 'active' : ''}`}
                              onClick={() => handleSwitchEditorMode('item')}
                            >
                              逐条
                            </button>
                            <button
                              type="button"
                              className={`zkb-seg-mini-btn ${editorMode === 'bulk' ? 'active' : ''}`}
                              onClick={() => handleSwitchEditorMode('bulk')}
                            >
                              批量
                            </button>
                          </div>
                        </div>

                        {editorMode === 'item' ? (
                          <div className="zkb-editor-items-list">
                            {editingGroup.items.map((text, idx) => {
                              const len = text.trim().length;
                              const over = len > COMMENT_MAX_CHARS;
                              return (
                                <div
                                  key={`${editingGroup.id}-item-${idx}`}
                                  className={`zkb-editor-item-row ${over ? 'over' : ''}`}
                                >
                                  <span className="zkb-editor-idx zkb-tabular">#{idx + 1}</span>
                                  <input
                                    type="text"
                                    className="zkb-text-input"
                                    placeholder="输入自动发送的评论内容（建议 ≤50 字）"
                                    value={text}
                                    onChange={(e) =>
                                      handleUpdateDraftItem(editingGroup.id, idx, e.target.value)
                                    }
                                  />
                                  <span
                                    className={`zkb-char-count zkb-tabular ${over ? 'over' : ''}`}
                                    title={over ? '超过 50 字上线，发送时可能被截断' : '当前字数'}
                                  >
                                    {len}/{COMMENT_MAX_CHARS}
                                  </span>
                                  <button
                                    type="button"
                                    className="zkb-icon-btn danger"
                                    aria-label={`删除第 ${idx + 1} 条评论`}
                                    onClick={() => handleRemoveDraftItem(editingGroup.id, idx)}
                                  >
                                    ×
                                  </button>
                                </div>
                              );
                            })}
                            <button
                              type="button"
                              className="zkb-btn xs full"
                              onClick={() => handleAddDraftItem(editingGroup.id)}
                            >
                              + 添加一条评论
                            </button>
                          </div>
                        ) : (
                          <div className="zkb-editor-bulk-wrap">
                            <textarea
                              className={`zkb-textarea ${bulkLineAudit.overLimit.length > 0 ? 'over' : ''}`}
                              rows={6}
                              placeholder="每行一条评论，空行将自动忽略（单条建议 ≤50 字）"
                              value={bulkText}
                              onChange={(e) => setBulkText(e.target.value)}
                            />
                            <div className="zkb-bulk-meta zkb-tabular">
                              <span>有效 {bulkLineAudit.nonEmptyCount} 条</span>
                              {bulkLineAudit.overLimit.length > 0 ? (
                                <span className="over">
                                  超 50 字：
                                  {bulkLineAudit.overLimit
                                    .slice(0, 4)
                                    .map((x) => `第${x.lineNo}行(${x.length}/50)`)
                                    .join('、')}
                                  {bulkLineAudit.overLimit.length > 4 ? '…' : ''}
                                </span>
                              ) : (
                                <span className="ok">字数均在 50 字内</span>
                              )}
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </>
                ) : (
                  <div className="zkb-empty-inline">当前无本机分组，点击「+ 新建组」添加</div>
                )}

                <div className="zkb-local-editor-foot">
                  <span className="zkb-form-hint">仅本机生效，不修改云端店铺配置</span>
                  <div className="zkb-btn-row">
                    <button
                      type="button"
                      className="zkb-btn xs"
                      onClick={() => setLocalEditorOpen(false)}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="zkb-btn xs primary"
                      onClick={() => void handleSaveLocalEditor()}
                    >
                      保存本机微调
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Auto-Pin Nth Comment Multi-Select Tags */}
            <div className="zkb-form-block">
              <div className="zkb-form-head-inline">
                <span className="zkb-form-label">选择自动置顶评论序号</span>
                {config.autoComment.autoPinIndices.length > 0 && (
                  <button
                    type="button"
                    className="zkb-link-btn muted"
                    onClick={() =>
                      void onSaveConfigPatch({
                        autoComment: { autoPinIndices: [] },
                      })
                    }
                  >
                    清空置顶
                  </button>
                )}
              </div>
              {pinIndexCandidates.length > 0 ? (
                <div className="zkb-chip-wrap">
                  {pinIndexCandidates.map((n) => {
                    const selected = config.autoComment.autoPinIndices.includes(n);
                    return (
                      <button
                        key={`pin-${n}`}
                        type="button"
                        className={`zkb-pin-chip zkb-tabular ${selected ? 'active' : ''}`}
                        aria-pressed={selected}
                        onClick={() => handleToggleAutoPinIndex(n)}
                      >
                        {n}号评论
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="zkb-form-hint">当前分组暂无评论条目</div>
              )}
            </div>

            {/* Active Group Comment Preview with N/50 char counter */}
            <div className="zkb-form-block">
              <div className="zkb-form-head-inline">
                <span className="zkb-form-label">
                  当前话术预览（{activeGroupItems.length}条）
                  {overLimitCount > 0 && (
                    <span className="zkb-over-warn"> · {overLimitCount}条超50字</span>
                  )}
                </span>
                {activeGroupItems.length > 0 && (
                  <button
                    type="button"
                    className="zkb-link-btn muted"
                    onClick={() => setPreviewExpanded((v) => !v)}
                  >
                    {previewExpanded ? '收起' : '展开'}
                  </button>
                )}
              </div>

              {previewExpanded && activeGroupItems.length > 0 && (
                <div className="zkb-comment-preview-list">
                  {activeGroupItems.map((line, idx) => {
                    const num = idx + 1;
                    const len = line.trim().length;
                    const over = len > COMMENT_MAX_CHARS;
                    const pinned = config.autoComment.autoPinIndices.includes(num);
                    const isCurrent =
                      commentRunning && snap?.autoComment.currentIndex === idx;
                    return (
                      <div
                        key={`preview-${idx}`}
                        className={`zkb-comment-preview-row ${over ? 'over' : ''} ${isCurrent ? 'current' : ''}`}
                      >
                        <span
                          className={`zkb-comment-num zkb-tabular ${pinned ? 'pinned' : ''}`}
                          title={pinned ? `第 ${num} 号评论（自动置顶）` : `第 ${num} 号评论`}
                        >
                          {num}
                          {pinned ? '顶' : ''}
                        </span>
                        <span className="zkb-comment-preview-text">{line}</span>
                        <span className={`zkb-char-count zkb-tabular ${over ? 'over' : ''}`}>
                          {len}/{COMMENT_MAX_CHARS}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* =================================================================
          SUB-TAB 2: 自动讲解设置
         ================================================================= */}
      {activeSubTab === 'explain' && (
        <div className="zkb-auto-section">
          {/* Prominent Yielded-To-AI Banner */}
          {snap?.explainCarousel.status === 'yielded_to_ai' && (
            <div className="zkb-yield-banner">
              <div className="zkb-yield-main">
                <strong className="zkb-yield-title">
                  已让位给{' '}
                  {snap.explainCarousel.yieldedToLinkIndex
                    ? `${snap.explainCarousel.yieldedToLinkIndex} 号求讲`
                    : 'AI 弹幕求讲'}
                </strong>
                {snap.explainCarousel.yieldReason && (
                  <span className="zkb-yield-reason">{snap.explainCarousel.yieldReason}</span>
                )}
              </div>
              <button
                type="button"
                className="zkb-btn xs primary"
                onClick={() => void onDispatchCmd({ type: 'resume_carousel_now' })}
              >
                立即恢复轮播
              </button>
            </div>
          )}

          <div className="zkb-card zkb-auto-card">
            <div className="zkb-auto-card-head">
              <div className="zkb-auto-title-group">
                <span className="zkb-card-title">自动讲解设置</span>
                <span className={`zkb-status-badge tone-${explainStatus.tone}`}>
                  {explainStatus.label}
                  {explainStatus.tone === 'running' && explainNextSec !== null
                    ? ` · ${explainNextSec}s`
                    : ''}
                </span>
              </div>
              <ToggleSwitch
                checked={explainRunning}
                ariaLabel="自动讲解总开关"
                onChange={(next) =>
                  void onDispatchCmd({
                    type: 'toggle_module',
                    module: 'explainCarousel',
                    running: next,
                  })
                }
              />
            </div>

            {snap?.explainCarousel.lastError && (
              <div className="zkb-inline-alert tone-error">{snap.explainCarousel.lastError}</div>
            )}

            <div className="zkb-stat-strip zkb-tabular">
              <span className="zkb-ellipsis">
                当前：
                <strong>
                  {snap?.explainCarousel.currentLinkIndex
                    ? `${snap.explainCarousel.currentLinkIndex}号${snap.explainCarousel.currentTitle ? ` · ${snap.explainCarousel.currentTitle}` : ''}`
                    : '待锁定商品'}
                </strong>
              </span>
              <span>
                已轮播 <strong>{snap?.explainCarousel.cycleCount ?? 0}</strong> 轮
              </span>
            </div>

            {/* Persistent switch */}
            <div className="zkb-form-row">
              <div className="zkb-form-label-col">
                <span className="zkb-form-label">是否常驻</span>
                <span className="zkb-form-hint">下一场开播自动保持自动讲解开关</span>
              </div>
              <ToggleSwitch
                checked={config.explainCarousel.persistent}
                ariaLabel="自动讲解是否常驻"
                onChange={(next) =>
                  void onSaveConfigPatch({
                    explainCarousel: { persistent: next },
                  })
                }
              />
            </div>

            {/* Single Product Explain Timing Mode */}
            <div className="zkb-form-block">
              <span className="zkb-form-label">单商品讲解设置</span>
              <div className="zkb-radio-stack">
                <label
                  className={`zkb-radio-card ${config.explainCarousel.singleMode === 'continuous' ? 'active' : ''}`}
                >
                  <input
                    type="radio"
                    name="zkb-explain-single-mode"
                    checked={config.explainCarousel.singleMode === 'continuous'}
                    onChange={() =>
                      void onSaveConfigPatch({
                        explainCarousel: { singleMode: 'continuous' },
                      })
                    }
                  />
                  <span>一直讲（掉讲解自动补点）</span>
                </label>

                <div
                  className={`zkb-radio-card ${config.explainCarousel.singleMode === 'periodic' ? 'active' : ''}`}
                  onClick={() => {
                    if (config.explainCarousel.singleMode !== 'periodic') {
                      void onSaveConfigPatch({
                        explainCarousel: { singleMode: 'periodic' },
                      });
                    }
                  }}
                >
                  <input
                    type="radio"
                    name="zkb-explain-single-mode"
                    aria-label="周期弹卡模式"
                    checked={config.explainCarousel.singleMode === 'periodic'}
                    onChange={() =>
                      void onSaveConfigPatch({
                        explainCarousel: { singleMode: 'periodic' },
                      })
                    }
                  />
                  <div
                    className="zkb-periodic-inline"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <span>每</span>
                    <NumericField
                      value={config.explainCarousel.intervalSec}
                      min={3}
                      max={300}
                      compact
                      ariaLabel="弹卡间隔秒数"
                      onCommit={(v) =>
                        void onSaveConfigPatch({
                          explainCarousel: {
                            singleMode: 'periodic',
                            intervalSec: v,
                          },
                        })
                      }
                    />
                    <span>秒弹一次，持续</span>
                    <NumericField
                      value={config.explainCarousel.durationSec}
                      min={3}
                      max={300}
                      compact
                      ariaLabel="单次持续秒数"
                      onCommit={(v) =>
                        void onSaveConfigPatch({
                          explainCarousel: {
                            singleMode: 'periodic',
                            durationSec: v,
                          },
                        })
                      }
                    />
                    <span>秒</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Single Product Lock (when multiEnabled is OFF) */}
            {!config.explainCarousel.multiEnabled && (
              <div className="zkb-form-block">
                <div className="zkb-form-head-inline">
                  <span className="zkb-form-label">单品锁定目标</span>
                  {selectedSingleExplainValue && explainRunning && (
                    <span className="zkb-form-hint">暂停重开后生效</span>
                  )}
                </div>
                <select
                  className="zkb-select"
                  aria-label="单品讲解锁定目标"
                  value={selectedSingleExplainValue}
                  onChange={(e) => handleChangeSingleExplainTarget(e.target.value)}
                >
                  <option value="">跟随当前正在讲解的商品（默认）</option>
                  {selectedSingleExplainOptionMissing && (
                    <option value={selectedSingleExplainValue}>
                      已锁定：
                      {runtime.sessionOverrides.singleExplainLinkIndex
                        ? `${runtime.sessionOverrides.singleExplainLinkIndex}号链接`
                        : runtime.sessionOverrides.singleExplainProductId}
                      （待商品列表同步）
                    </option>
                  )}
                  {products.map((p) => {
                    const val = p.productId ? `pid:${p.productId}` : `idx:${p.linkIndex}`;
                    return (
                      <option key={val} value={val}>
                        {p.linkNo || `${p.linkIndex}号`} · {p.title}
                        {p.isExplaining ? ' [讲解中]' : ''}
                      </option>
                    );
                  })}
                </select>
              </div>
            )}

            {/* Companion toggles */}
            <div className="zkb-toggle-grid">
              <div className="zkb-toggle-tile">
                <span>自动提词</span>
                <ToggleSwitch
                  checked={config.explainCarousel.autoPromptBoard}
                  ariaLabel="自动提词"
                  onChange={(next) =>
                    void onSaveConfigPatch({
                      explainCarousel: { autoPromptBoard: next },
                    })
                  }
                />
              </div>
              <div className="zkb-toggle-tile">
                <span>自动发送卖点</span>
                <ToggleSwitch
                  checked={config.explainCarousel.autoSendSellingPoint}
                  ariaLabel="自动发送卖点"
                  onChange={(next) =>
                    void onSaveConfigPatch({
                      explainCarousel: { autoSendSellingPoint: next },
                    })
                  }
                />
              </div>
              <div className="zkb-toggle-tile">
                <span>自动置顶</span>
                <ToggleSwitch
                  checked={config.explainCarousel.autoPinSellingPoint}
                  ariaLabel="卖点自动置顶"
                  onChange={(next) =>
                    void onSaveConfigPatch({
                      explainCarousel: { autoPinSellingPoint: next },
                    })
                  }
                />
              </div>
              <div className="zkb-toggle-tile">
                <span title="买家弹幕求讲或 AI 视觉识款时暂停轮播，结束后自动恢复">
                  插队协作
                </span>
                <ToggleSwitch
                  checked={config.explainCarousel.interleaveWithAiExplain}
                  ariaLabel="AI 讲解插队协作"
                  onChange={(next) =>
                    void onSaveConfigPatch({
                      explainCarousel: {
                        interleaveWithAiExplain: next,
                      },
                    })
                  }
                />
              </div>
            </div>

            {/* Multi-Product Auto Carousel */}
            <div className="zkb-divider" />
            <div className="zkb-form-row">
              <div className="zkb-form-label-col">
                <span className="zkb-form-label">多商品自动轮播</span>
                <span className="zkb-form-hint">
                  按编排顺序循环切换讲解多个链接（关闭则为单商品循环）
                </span>
              </div>
              <ToggleSwitch
                checked={config.explainCarousel.multiEnabled}
                ariaLabel="多商品自动轮播"
                onChange={(next) =>
                  void onSaveConfigPatch({
                    explainCarousel: { multiEnabled: next },
                  })
                }
              />
            </div>

            {config.explainCarousel.multiEnabled && (
              <div className="zkb-carousel-box">
                <div className="zkb-carousel-toolbar">
                  <div className="zkb-seg-mini">
                    <button
                      type="button"
                      className={`zkb-seg-mini-btn ${config.explainCarousel.order === 'sequential' ? 'active' : ''}`}
                      onClick={() =>
                        void onSaveConfigPatch({
                          explainCarousel: { order: 'sequential' },
                        })
                      }
                    >
                      按序
                    </button>
                    <button
                      type="button"
                      className={`zkb-seg-mini-btn ${config.explainCarousel.order === 'random' ? 'active' : ''}`}
                      onClick={() =>
                        void onSaveConfigPatch({
                          explainCarousel: { order: 'random' },
                        })
                      }
                    >
                      随机
                    </button>
                  </div>

                  <label className="zkb-check-inline">
                    <input
                      type="checkbox"
                      checked={config.explainCarousel.loopRestart}
                      onChange={(e) =>
                        void onSaveConfigPatch({
                          explainCarousel: {
                            loopRestart: e.target.checked,
                          },
                        })
                      }
                    />
                    <span>循环重播</span>
                  </label>

                  <button
                    type="button"
                    className="zkb-btn xs accent"
                    onClick={() => void onDispatchCmd({ type: 'restart_carousel' })}
                  >
                    重新轮播
                  </button>
                </div>

                {/* Selection mode switcher */}
                <div className="zkb-subtabs compact cols-2" role="tablist" aria-label="轮播选品方式">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={config.explainCarousel.selectionMode === 'by_index'}
                    className={`zkb-subtab ${config.explainCarousel.selectionMode === 'by_index' ? 'active' : ''}`}
                    onClick={() =>
                      void onSaveConfigPatch({
                        explainCarousel: { selectionMode: 'by_index' },
                      })
                    }
                  >
                    指定序号轮播讲解
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={config.explainCarousel.selectionMode === 'by_product'}
                    className={`zkb-subtab ${config.explainCarousel.selectionMode === 'by_product' ? 'active' : ''}`}
                    onClick={() =>
                      void onSaveConfigPatch({
                        explainCarousel: {
                          selectionMode: 'by_product',
                        },
                      })
                    }
                  >
                    指定商品轮播讲解
                  </button>
                </div>

                {/* Order Chips + Select All / Clear All */}
                <div className="zkb-form-block">
                  <div className="zkb-form-head-inline">
                    <span className="zkb-form-label">
                      讲解顺序（
                      {config.explainCarousel.selectionMode === 'by_index'
                        ? config.explainCarousel.selectedIndices.length
                        : config.explainCarousel.selectedProductIds.length}
                      ）
                    </span>
                    <div className="zkb-btn-row">
                      <button
                        type="button"
                        className="zkb-btn xs"
                        onClick={handleSelectAllCarouselTargets}
                      >
                        全选
                      </button>
                      <button
                        type="button"
                        className="zkb-btn xs danger"
                        onClick={handleClearCarouselTargets}
                      >
                        全删
                      </button>
                    </div>
                  </div>

                  {config.explainCarousel.selectionMode === 'by_index' ? (
                    config.explainCarousel.selectedIndices.length > 0 ? (
                      <div className="zkb-order-chips">
                        {config.explainCarousel.selectedIndices.map((idx, orderPos) => {
                          const prod = productsByIndex.get(idx);
                          return (
                            <button
                              key={`seq-idx-${idx}`}
                              type="button"
                              className="zkb-order-chip zkb-tabular"
                              title={`第 ${orderPos + 1} 拍：${prod ? prod.title : `${idx}号链接`}（点击移除）`}
                              onClick={() => handleToggleCarouselIndex(idx)}
                            >
                              <span>{idx}号</span>
                              <span className="x" aria-hidden="true">
                                ×
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="zkb-form-hint">请点选下方序号编排轮播顺序</div>
                    )
                  ) : config.explainCarousel.selectedProductIds.length > 0 ? (
                    <div className="zkb-order-chips">
                      {config.explainCarousel.selectedProductIds.map((pid, orderPos) => {
                        const prod = productsById.get(pid);
                        const label = prod
                          ? `${prod.linkNo || `${prod.linkIndex}号`} ${prod.title.slice(0, 6)}`
                          : pid.slice(-6);
                        return (
                          <button
                            key={`seq-pid-${pid}`}
                            type="button"
                            className="zkb-order-chip"
                            title={`第 ${orderPos + 1} 拍：${prod?.title || pid}（点击移除）`}
                            onClick={() => handleToggleCarouselProduct(pid)}
                          >
                            <span className="zkb-ellipsis">{label}</span>
                            <span className="x" aria-hidden="true">
                              ×
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="zkb-form-hint">请勾选下方商品编排轮播顺序</div>
                  )}
                </div>

                {/* Mode 1: 1..N Index Grid */}
                {config.explainCarousel.selectionMode === 'by_index' ? (
                  <div className="zkb-index-grid-wrap">
                    <div className="zkb-index-grid">
                      {Array.from({ length: effectiveIndexGridMax }, (_, i) => i + 1).map((n) => {
                        const orderPos = config.explainCarousel.selectedIndices.indexOf(n);
                        const selected = orderPos !== -1;
                        const prod = productsByIndex.get(n);
                        const isLive = Boolean(prod?.isExplaining);
                        return (
                          <button
                            key={`idx-cell-${n}`}
                            type="button"
                            className={`zkb-index-cell zkb-tabular ${selected ? 'selected' : ''} ${isLive ? 'explaining' : ''}`}
                            aria-pressed={selected}
                            title={
                              prod
                                ? `${n}号：${prod.title}${isLive ? '（讲解中）' : ''}`
                                : `${n}号链接`
                            }
                            onClick={() => handleToggleCarouselIndex(n)}
                          >
                            <span>{n}</span>
                            {selected && <sup className="zkb-index-seq">{orderPos + 1}</sup>}
                          </button>
                        );
                      })}
                    </div>
                    {effectiveIndexGridMax < 100 && (
                      <button
                        type="button"
                        className="zkb-btn xs full"
                        onClick={() => setIndexGridCap((c) => Math.min(100, c + 12))}
                      >
                        显示更多序号（当前 1~{effectiveIndexGridMax}）
                      </button>
                    )}
                  </div>
                ) : (
                  /* Mode 2: Specific Product Checklist */
                  <div className="zkb-product-picker">
                    <input
                      type="text"
                      className="zkb-text-input"
                      placeholder="搜索商品编号或标题..."
                      value={productFilter}
                      onChange={(e) => setProductFilter(e.target.value)}
                    />
                    {filteredProductsForCarousel.length > 0 ? (
                      <div className="zkb-product-check-list">
                        {filteredProductsForCarousel.map((p) => {
                          const pid = p.productId;
                          const orderPos = pid
                            ? config.explainCarousel.selectedProductIds.indexOf(pid)
                            : -1;
                          const selected = orderPos !== -1;
                          return (
                            <label
                              key={`${p.productId || p.linkNo}_${p.linkIndex}`}
                              className={`zkb-product-check-row ${selected ? 'selected' : ''}`}
                            >
                              <input
                                type="checkbox"
                                checked={selected}
                                disabled={!pid}
                                onChange={() => handleToggleCarouselProduct(pid)}
                              />
                              <span className="zkb-link-chip zkb-tabular">
                                {p.linkNo || `${p.linkIndex}号`}
                              </span>
                              <span className="zkb-ellipsis zkb-product-check-title" title={p.title}>
                                {p.title}
                              </span>
                              {selected && (
                                <span className="zkb-seq-pill zkb-tabular">#{orderPos + 1}</span>
                              )}
                            </label>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="zkb-empty-inline">
                        {products.length === 0 ? '尚未读取到中控台商品列表' : '无匹配商品'}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* =================================================================
          SUB-TAB 3: 自动发福袋
         ================================================================= */}
      {activeSubTab === 'luckybag' && (
        <div className="zkb-auto-section">
          <div className="zkb-card zkb-auto-card">
            <div className="zkb-auto-card-head">
              <div className="zkb-auto-title-group">
                <span className="zkb-card-title">自动发福袋</span>
                <span className={`zkb-status-badge tone-${luckyStatus.tone}`}>
                  {luckyStatus.label}
                  {luckyStatus.tone === 'running' && luckyNextSec !== null
                    ? ` · ${luckyNextSec}s`
                    : ''}
                </span>
              </div>
              <ToggleSwitch
                checked={luckyRunning}
                ariaLabel="自动发福袋总开关"
                onChange={(next) =>
                  void onDispatchCmd({ type: 'toggle_module', module: 'autoLuckyBag', running: next })
                }
              />
            </div>

            {snap?.autoLuckyBag.lastError && (
              <div className="zkb-inline-alert tone-error">{snap.autoLuckyBag.lastError}</div>
            )}

            {/* Sub-tabs: 福袋列表 / 批量复制记录 */}
            <div className="zkb-subtabs compact cols-2" role="tablist" aria-label="福袋视图切换">
              <button
                type="button"
                role="tab"
                aria-selected={luckySubTab === 'list'}
                className={`zkb-subtab ${luckySubTab === 'list' ? 'active' : ''}`}
                onClick={() => setLuckySubTab('list')}
              >
                福袋列表（{templateGroups.length}）
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={luckySubTab === 'copy_logs'}
                className={`zkb-subtab ${luckySubTab === 'copy_logs' ? 'active' : ''}`}
                onClick={() => setLuckySubTab('copy_logs')}
              >
                批量复制记录（{copyLogs.length}）
              </button>
            </div>

            {luckySubTab === 'list' ? (
              <>
                {/* Persistent + Interval */}
                <div className="zkb-form-row">
                  <div className="zkb-form-label-col">
                    <span className="zkb-form-label">是否常驻</span>
                    <span className="zkb-form-hint">下一场开播自动保持自动发福袋状态</span>
                  </div>
                  <ToggleSwitch
                    checked={config.autoLuckyBag.persistent}
                    ariaLabel="自动发福袋是否常驻"
                    onChange={(next) =>
                      void onSaveConfigPatch({
                        autoLuckyBag: { persistent: next },
                      })
                    }
                  />
                </div>

                <div className="zkb-form-row">
                  <span className="zkb-form-label">空位补发间隔</span>
                  <NumericField
                    value={config.autoLuckyBag.intervalSec}
                    min={1}
                    max={120}
                    unit="秒"
                    ariaLabel="发福袋间隔秒数"
                    onCommit={(v) =>
                      void onSaveConfigPatch({
                        autoLuckyBag: { intervalSec: v },
                      })
                    }
                  />
                </div>

                {/* Launch Mode */}
                <div className="zkb-form-block">
                  <span className="zkb-form-label">发放方式</span>
                  <div className="zkb-mode-grid-3">
                    {(
                      [
                        { key: 'multi_loop', label: '多循环发放', hint: '最多同时2个' },
                        { key: 'single_loop', label: '单循环发放', hint: '同时1个' },
                        { key: 'list_loop', label: '按列表循环', hint: '旧版顺序' },
                      ] as Array<{
                        key: AutoLuckyBagTemplateConfig['mode'];
                        label: string;
                        hint: string;
                      }>
                    ).map((m) => (
                      <button
                        key={m.key}
                        type="button"
                        className={`zkb-mode-card ${config.autoLuckyBag.mode === m.key ? 'active' : ''}`}
                        onClick={() =>
                          void onSaveConfigPatch({
                            autoLuckyBag: { mode: m.key },
                          })
                        }
                      >
                        <strong>{m.label}</strong>
                        <span>{m.hint}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Concurrency selector for multi_loop (strictly 1..2) */}
                {config.autoLuckyBag.mode === 'multi_loop' && (
                  <div className="zkb-form-row">
                    <div className="zkb-form-label-col">
                      <span className="zkb-form-label">同时投放上限</span>
                      <span className="zkb-form-hint">兼容抖音单场最多同时 2 个活动</span>
                    </div>
                    <div className="zkb-seg-mini">
                      <button
                        type="button"
                        className={`zkb-seg-mini-btn ${effectiveMaxLuckyConcurrent === 1 ? 'active' : ''}`}
                        onClick={() =>
                          void onSaveConfigPatch({
                            autoLuckyBag: { maxConcurrent: 1 },
                          })
                        }
                      >
                        1个
                      </button>
                      <button
                        type="button"
                        className={`zkb-seg-mini-btn ${effectiveMaxLuckyConcurrent === 2 ? 'active' : ''}`}
                        onClick={() =>
                          void onSaveConfigPatch({
                            autoLuckyBag: { maxConcurrent: 2 },
                          })
                        }
                      >
                        2个
                      </button>
                    </div>
                  </div>
                )}

                {/* Active running bags banner */}
                {runningActivities.length > 0 && (
                  <div className="zkb-running-bags-box">
                    <div className="zkb-running-bags-head zkb-tabular">
                      <span>
                        投放中活动（{runningActivities.length}/{effectiveMaxLuckyConcurrent}）
                      </span>
                      <span>已自动发 {snap?.autoLuckyBag.launchedCount ?? 0} 次</span>
                    </div>
                    {runningActivities.map((act) => {
                      const remSec =
                        typeof act.countdownSec === 'number'
                          ? Math.max(0, Math.round(act.countdownSec) - bagElapsedSec)
                          : undefined;
                      return (
                        <div key={act.activityId} className="zkb-running-bag-row">
                          <span className="zkb-ellipsis" title={act.prizeName}>
                            {act.prizeName}
                          </span>
                          <span className="zkb-bag-timer zkb-tabular">
                            {remSec !== undefined ? formatCountdown(remSec) : '进行中'}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Batch Copy Progress Bar */}
                {batchCopyProgress?.active && (
                  <div className="zkb-copy-progress-box">
                    <div className="zkb-copy-progress-head">
                      <span className="zkb-ellipsis">
                        正在复制「{batchCopyProgress.prizeName}」{' '}
                        <strong className="zkb-tabular">
                          {batchCopyProgress.done}/{batchCopyProgress.total}
                        </strong>
                        {batchCopyProgress.failed > 0 && (
                          <span className="zkb-over-warn">（失败 {batchCopyProgress.failed}）</span>
                        )}
                      </span>
                      <button
                        type="button"
                        className="zkb-btn xs danger"
                        onClick={() => void onDispatchCmd({ type: 'abort_batch_copy_lucky_bags' })}
                      >
                        中止
                      </button>
                    </div>
                    <div className="zkb-progress-track">
                      <div
                        className="zkb-progress-fill"
                        style={{
                          width: `${Math.min(
                            100,
                            Math.round(
                              (batchCopyProgress.done / Math.max(1, batchCopyProgress.total)) * 100,
                            ),
                          )}%`,
                        }}
                      />
                    </div>
                  </div>
                )}

                {/* Action Toolbar */}
                <div className="zkb-bag-toolbar">
                  <button
                    type="button"
                    className="zkb-btn xs accent"
                    disabled={refreshingBags}
                    onClick={() => void handleRefreshLuckyBags()}
                  >
                    {refreshingBags ? '刷新中...' : '刷新列表'}
                  </button>
                  <button
                    type="button"
                    className="zkb-btn xs"
                    disabled={templateGroups.length === 0 || Boolean(batchCopyProgress?.active)}
                    onClick={() => openCopyModal()}
                  >
                    批量复制
                  </button>
                  <button
                    type="button"
                    className="zkb-btn xs danger"
                    disabled={selectedPendingActivityIds.length === 0}
                    onClick={() => setDeleteModalOpen(true)}
                  >
                    批量删除
                    {selectedPendingActivityIds.length > 0
                      ? `(${selectedPendingActivityIds.length})`
                      : ''}
                  </button>
                </div>

                {/* Template Groups Header */}
                {templateGroups.length > 0 && (
                  <div className="zkb-form-head-inline">
                    <span className="zkb-form-hint">
                      已勾选 {selectedTemplateGroups.length}/{templateGroups.length} 组参与循环
                    </span>
                    <button
                      type="button"
                      className="zkb-link-btn muted"
                      onClick={() => {
                        const allSelected =
                          templateGroups.length > 0 &&
                          templateGroups.every((g) => selectedBagSet.has(g.templateKey));
                        void updateSelectedBagKeys(
                          allSelected ? [] : templateGroups.map((g) => g.templateKey),
                        );
                      }}
                    >
                      {templateGroups.every((g) => selectedBagSet.has(g.templateKey))
                        ? '取消全选'
                        : '全选模板'}
                    </button>
                  </div>
                )}

                {/* Grouped Lucky Bag Cards */}
                {templateGroups.length > 0 ? (
                  <div className="zkb-bag-list">
                    {templateGroups.map((group) => {
                      const checked = selectedBagSet.has(group.templateKey);
                      const nextAvailableId = group.pendingActivityIds.find(
                        (id) => !inFlightBagIds.has(id),
                      );
                      const groupHasInFlight = group.pendingActivityIds.some((id) =>
                        inFlightBagIds.has(id),
                      );
                      const allPendingInFlight =
                        group.pendingActivityIds.length > 0 && !nextAvailableId;
                      const showLaunchingState =
                        allPendingInFlight ||
                        (groupHasInFlight && effectiveActiveBagCount >= 2);
                      const nearestCountdown =
                        group.nearestCountdownSec !== undefined
                          ? Math.max(0, Math.round(group.nearestCountdownSec) - bagElapsedSec)
                          : undefined;
                      const drawLabel =
                        group.drawTimeText || `${group.drawDurationMin || 0}分钟开奖`;
                      const diff = templateDiffs[group.templateKey];
                      return (
                        <div
                          key={group.templateKey}
                          className={`zkb-bag-card ${checked ? 'selected' : ''} ${
                            diff ? 'has-diff' : ''
                          }`}
                        >
                          <div className="zkb-bag-card-top">
                            <input
                              type="checkbox"
                              className="zkb-bag-checkbox"
                              aria-label={`勾选福袋模板 ${group.prizeName}`}
                              checked={checked}
                              onChange={() => handleToggleBagTemplate(group.templateKey)}
                            />
                            {group.prizeImageUrl ? (
                              <img
                                src={group.prizeImageUrl}
                                alt={group.prizeName}
                                className="zkb-bag-thumb"
                              />
                            ) : (
                              <div className="zkb-bag-thumb placeholder" aria-hidden="true">
                                福
                              </div>
                            )}
                            <div className="zkb-bag-info">
                              <div className="zkb-bag-title-line">
                                <strong className="zkb-bag-title zkb-ellipsis" title={group.prizeName}>
                                  {group.prizeName}
                                </strong>
                                <div className="zkb-bag-badges">
                                  {diff && (
                                    <span className="zkb-bag-diff-badge" title={diff.summary}>
                                      ⚠️ 口令差{diff.diffCount}字
                                    </span>
                                  )}
                                  {group.runningCount > 0 && (
                                    <span className="zkb-bag-running-pill zkb-tabular">
                                      投放中 {group.runningCount}
                                      {nearestCountdown !== undefined
                                        ? ` · ${formatCountdown(nearestCountdown)}`
                                        : ''}
                                    </span>
                                  )}
                                </div>
                              </div>
                              <div className="zkb-bag-meta">
                                <span
                                  className="zkb-ellipsis"
                                  title={
                                    diff
                                      ? `${group.conditionText || '无'}（${diff.summary}）`
                                      : group.conditionText
                                  }
                                >
                                  条件：
                                  {renderHighlightedCondition(
                                    group.conditionText || '',
                                    diff?.diffIndices,
                                  )}
                                </span>
                                <span>开奖：{drawLabel}</span>
                              </div>
                              <div className="zkb-bag-meta zkb-tabular">
                                <span>
                                  价值 ¥{group.prizeValueYuan} · {group.prizeCount}份
                                </span>
                                <span className="zkb-bag-remaining">
                                  剩余福袋数量: {group.remainingCount}
                                </span>
                              </div>
                            </div>
                          </div>

                          <div className="zkb-bag-card-foot">
                            <button
                              type="button"
                              className="zkb-btn xs"
                              disabled={
                                !group.sampleActivityId || Boolean(batchCopyProgress?.active)
                              }
                              onClick={() => openCopyModal(group)}
                            >
                              复制
                            </button>
                            <button
                              type="button"
                              className="zkb-btn xs primary"
                              disabled={
                                group.remainingCount === 0 ||
                                allPendingInFlight ||
                                effectiveActiveBagCount >= 2
                              }
                              onClick={() =>
                                void onDispatchCmd({
                                  type: 'start_lucky_bag_now',
                                  templateKey: group.templateKey,
                                  ...(nextAvailableId ? { activityId: nextAvailableId } : {}),
                                })
                              }
                            >
                              {showLaunchingState ? '发放中...' : '开始发放'}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="zkb-empty-inline">
                    暂无福袋数据，点击「刷新列表」从中控台拉取当前超级福袋
                  </div>
                )}
              </>
            ) : (
              /* Copy Logs Sub-tab */
              <div className="zkb-copy-logs-list">
                {copyLogs.length > 0 ? (
                  copyLogs.map((entry) => (
                    <div key={entry.id} className="zkb-copy-log-row">
                      <div className="zkb-copy-log-head">
                        <strong className="zkb-ellipsis" title={entry.prizeName}>
                          {entry.prizeName}
                        </strong>
                        <span className={`zkb-copy-status tone-${entry.status}`}>
                          {entry.status === 'done'
                            ? '已完成'
                            : entry.status === 'aborted'
                              ? '已中止'
                              : '失败'}
                        </span>
                      </div>
                      <div className="zkb-copy-log-meta zkb-tabular">
                        <span>{formatDateTime(entry.timestamp)}</span>
                        <span>
                          成功 {entry.succeededCount}/{entry.requestedCount}
                          {entry.failedCount > 0 ? ` · 失败 ${entry.failedCount}` : ''}
                        </span>
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="zkb-empty-inline">暂无批量复制记录</div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* =================================================================
          BOTTOM COMPACT UNIFIED RUN LOG (up to 30 entries)
         ================================================================= */}
      <div className="zkb-card zkb-log-card">
        <div className="zkb-log-head">
          <span className="zkb-card-title">
            运行日志 <span className="zkb-log-count zkb-tabular">({recentLogs.length}/30)</span>
          </span>
          <button
            type="button"
            className="zkb-link-btn muted"
            onClick={() => setLogsExpanded((v) => !v)}
          >
            {logsExpanded ? '收起' : '展开'}
          </button>
        </div>

        {logsExpanded && (
          <div className="zkb-log-list">
            {recentLogs.length > 0 ? (
              recentLogs.map((log) => (
                <div key={log.id} className={`zkb-log-row level-${log.level}`}>
                  <span className="zkb-log-time zkb-tabular">{formatClock(log.timestamp)}</span>
                  <span className={`zkb-log-mod mod-${log.module}`}>
                    {getModuleLogTag(log.module)}
                  </span>
                  <span className="zkb-log-msg">{log.message}</span>
                </div>
              ))
            ) : (
              <div className="zkb-empty-inline">
                {snap ? '暂无自动化运行日志' : '等待连接直播中控台页面...'}
              </div>
            )}
          </div>
        )}
      </div>

      {/* =================================================================
          MODAL: 批量复制福袋 (1~50)
         ================================================================= */}
      {copyModalOpen && (
        <div
          className="zkb-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="批量复制福袋"
          onClick={() => setCopyModalOpen(false)}
        >
          <div className="zkb-modal" onClick={(e) => e.stopPropagation()}>
            <div className="zkb-modal-title">批量复制福袋</div>
            <div className="zkb-form-block">
              <span className="zkb-form-label">选择福袋模板</span>
              <select
                className="zkb-select"
                value={copyTargetGroup?.templateKey || ''}
                onChange={(e) => setCopyTargetKey(e.target.value)}
              >
                {templateGroups.map((g) => (
                  <option key={g.templateKey} value={g.templateKey}>
                    {g.prizeName}（剩余 {g.remainingCount}）
                  </option>
                ))}
              </select>
            </div>
            <div className="zkb-form-block">
              <span className="zkb-form-label">复制份数（1~50）</span>
              <div className="zkb-copy-count-row">
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={50}
                  className="zkb-text-input zkb-tabular"
                  value={copyCountDraft}
                  onChange={(e) => setCopyCountDraft(e.target.value)}
                />
                <div className="zkb-btn-row">
                  {[5, 10, 20, 50].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      className={`zkb-btn xs ${Number(copyCountDraft) === preset ? 'primary' : ''}`}
                      onClick={() => setCopyCountDraft(String(preset))}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <div className="zkb-modal-foot">
              <button
                type="button"
                className="zkb-btn xs"
                onClick={() => setCopyModalOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="zkb-btn xs primary"
                disabled={!copyTargetGroup}
                onClick={() => void handleConfirmBatchCopy()}
              >
                开始复制
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =================================================================
          MODAL: 批量删除福袋二次确认
         ================================================================= */}
      {deleteModalOpen && (
        <div
          className="zkb-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="确认批量删除福袋"
          onClick={() => setDeleteModalOpen(false)}
        >
          <div className="zkb-modal" onClick={(e) => e.stopPropagation()}>
            <div className="zkb-modal-title danger">确认批量删除待开始福袋</div>
            <div className="zkb-modal-body">
              即将删除已勾选的 <strong>{selectedTemplateGroups.length}</strong> 组模板下共{' '}
              <strong className="zkb-tabular">{selectedPendingActivityIds.length}</strong>{' '}
              个待开始福袋（投放中的活动不受影响），删除后不可恢复：
            </div>
            <div className="zkb-modal-list">
              {selectedTemplateGroups
                .filter((g) => g.pendingActivityIds.length > 0)
                .map((g) => (
                  <div key={g.templateKey} className="zkb-modal-list-item">
                    <span className="zkb-ellipsis">{g.prizeName}</span>
                    <span className="zkb-tabular">{g.pendingActivityIds.length} 个</span>
                  </div>
                ))}
            </div>
            <div className="zkb-modal-foot">
              <button
                type="button"
                className="zkb-btn xs"
                onClick={() => setDeleteModalOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="zkb-btn xs danger"
                onClick={() => void handleConfirmBatchDelete()}
              >
                确认删除
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
